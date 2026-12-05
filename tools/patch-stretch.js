// Two fixes to the Signalsmith Stretch web wrapper (MIT), applied when the app is built. Both only
// change how the wrapper feeds the library when it plays from loaded buffers; live input is untouched.
//
// 1. The wrapper re-seeks on every 128-sample render quantum. That shifts every frequency up by a
//    constant amount: about 0.4 Hz at 100% speed and 0.6 Hz at 50%, which is 14-20 cents on a low A
//    (55 Hz). During continuous playback we feed just the new input instead, as the library does for
//    live input (which has no offset), and still seek when playback jumps, loops or changes speed.
//
// 2. The library's own transposition lands 4-20 cents sharp, worst on low notes (+1 semitone on a
//    bass's low E comes out 20 cents sharp). Its plain time-stretch is exact, so we transpose by
//    resampling the input instead (a windowed-sinc interpolator, band-limited when shifting up) and
//    stretch that by the matching extra amount with the library's transposition left at zero.
const ANCHORS = [
  ['configure: config => {', 'configure: config => {\n\t\t\t\t\tthis.streamEnd = null;'],
  ['dropBuffers: toSeconds => {', 'dropBuffers: toSeconds => {\n\t\t\t\t\tthis.streamEnd = null;'],
  ['addBuffers: sampleBuffers => {', 'addBuffers: sampleBuffers => {\n\t\t\t\t\tthis.streamEnd = null;'],
  ['if (!currentMapSegment.active) {', 'if (!currentMapSegment.active) {\n\t\t\t\tthis.streamEnd = null;'],
  ['} else if (inputs?.length) {', '} else if (inputs?.length) {\n\t\t\t\tthis.streamEnd = null;'],
  ['wasmModule._setTransposeSemitones(currentMapSegment.semitones, currentMapSegment.tonalityHz/sampleRate);',
    '// [Chord Feature] buffer playback transposes by resampling (exact), so the library stays at 0\n\t\t\twasmModule._setTransposeSemitones(inputList[0]?.length ? currentMapSegment.semitones : 0, currentMapSegment.tonalityHz/sampleRate);'],
  ['process(inputList, outputList, parameters) {', `// [Chord Feature] input feeding helpers
		ccCopy(buffers, from, count) {
			buffers.forEach(b => b.fill(0, 0, count));
			let start = this.audioBuffersStart;
			for (let audioBuffer of this.audioBuffers) {
				let len = audioBuffer[0].length, a = Math.max(from, start), b = Math.min(from + count, start + len);
				if (b > a) buffers.forEach((buffer, c) => buffer.set(audioBuffer[c%audioBuffer.length].subarray(a - start, b - start), a - from));
				start += len;
			}
		}
		ccKernel(M) {
			if (this.ccK && this.ccK.M === M) return this.ccK;
			let fc = Math.min(1, 1/M), H = 8, T = Math.ceil(H/fc), taps = 2*T, P = 256, table = new Float32Array((P + 1)*taps);
			for (let p = 0; p <= P; p++) {
				let sum = 0;
				for (let j = 0; j < taps; j++) {
					let d = (j - T + 1) - p/P, x = d/T, v = 0;
					if (Math.abs(x) < 1) {
						let s = d === 0 ? 1 : Math.sin(Math.PI*fc*d)/(Math.PI*fc*d);
						v = fc*s*(0.42 + 0.5*Math.cos(Math.PI*x) + 0.08*Math.cos(2*Math.PI*x));
					}
					table[p*taps + j] = v; sum += v;
				}
				for (let j = 0; j < taps; j++) table[p*taps + j] /= sum;
			}
			return (this.ccK = {M, T, taps, P, table, ker: new Float32Array(taps)});
		}
		ccResample(buffers, from, count, M) {
			let {T, taps, P, table, ker} = this.ccKernel(M);
			let channels = buffers.length, list = this.audioBuffers;
			let one = list.length === 1 ? list[0] : null, oneStart = this.audioBuffersStart, oneLen = one ? one[0].length : 0;
			let at = (c, i) => { // slow path: any buffer layout, silence outside
				let start = this.audioBuffersStart;
				for (let audioBuffer of list) {
					let len = audioBuffer[0].length;
					if (i >= start && i < start + len) return audioBuffer[c%audioBuffer.length][i - start];
					start += len;
				}
				return 0;
			};
			for (let k = 0; k < count; k++) {
				let pos = (from + k)*M, i = Math.floor(pos), pf = (pos - i)*P, p0 = Math.min(P - 1, Math.floor(pf)), fr = pf - p0;
				let r0 = p0*taps, r1 = r0 + taps;
				for (let j = 0; j < taps; j++) ker[j] = table[r0 + j] + (table[r1 + j] - table[r0 + j])*fr;
				let first = i - T + 1 - oneStart;
				for (let c = 0; c < channels; c++) {
					let acc = 0;
					if (one && first >= 0 && first + taps <= oneLen) {
						let x = one[c%one.length];
						for (let j = 0; j < taps; j++) acc += x[first + j]*ker[j];
					} else {
						for (let j = 0; j < taps; j++) acc += at(c, i - T + 1 + j)*ker[j];
					}
					buffers[c][k] = acc;
				}
			}
		}

		process(inputList, outputList, parameters) {`],
];
const START = '// Fill the buffer with previous input';
const END = 'wasmModule._process(0, outputBlockSize);';
const STREAM = `// [Chord Feature] stream new input during continuous playback (seek only when it jumps), and
				// transpose by resampling: the stretch reads the input M times faster, at rate/M
				let M = Math.pow(2, (currentMapSegment.semitones || 0)/12);
				let rate = currentMapSegment.rate/M;
				let end = M === 1 ? inputSamplesEnd : Math.round(((inputTime - this.inputLatencySeconds)/M + this.inputLatencySeconds)*sampleRate);
				let buffers = outputList[0].map((_, c) => new Float32Array(memory, this.buffersIn[c], this.bufferLength));
				let fill = (from, count) => (M === 1 ? this.ccCopy(buffers, from, count) : this.ccResample(buffers, from, count, M));
				let newSamples = end - (this.streamEnd == null ? NaN : this.streamEnd);
				if (this.streamRate === rate && this.streamM === M && newSamples >= 0 && newSamples <= this.bufferLength && Math.abs(newSamples - rate*outputBlockSize) <= 2) {
					fill(end - newSamples, newSamples);
					wasmModule._process(newSamples, outputBlockSize);
				} else {
					fill(end - this.bufferLength, this.bufferLength);
					wasmModule._seek(this.bufferLength, rate);
					wasmModule._process(0, outputBlockSize);
				}
				this.streamEnd = end;
				this.streamRate = rate;
				this.streamM = M;`;

function patchStretch(src) {
  const once = (s, k) => { const i = s.indexOf(k); if (i < 0 || s.indexOf(k, i + 1) >= 0) throw new Error('signalsmith-stretch changed; check tools/patch-stretch.js (' + k.slice(0, 50) + ')'); return i; };
  for (const [k, v] of ANCHORS) { once(src, k); src = src.replace(k, () => v); }
  const a = once(src, START), b = once(src, END) + END.length;
  if (b < a) throw new Error('signalsmith-stretch changed; check tools/patch-stretch.js');
  return src.slice(0, a) + STREAM + src.slice(b);
}
module.exports = { patchStretch };

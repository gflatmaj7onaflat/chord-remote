#!/bin/bash
# robustness variants: more trials, quieter input, 44.1 kHz, heavy hum, out-of-tune instrument
cd "$(dirname "$0")/.."
run() { echo "### $*"; node test/run.js "$@" 2>&1 | grep -v "^    " | awk '/===|practice|silence|CPU/ { print; next } /^[A-Za-z_0-9 ]+ +(aug|sus|dim|cluster|glissUp|glissDown) / { print; next } /^[A-Za-z_0-9 ]+ +- / { if ($(NF-1)+0 > 0) print "  ORDINARY FIRED:", $0 }'; }

run --n 8 --seed 52 --gain -18
run --n 8 --seed 53 --sr 44100
run --n 8 --seed 54 --hum -48
run --n 8 --seed 55 --detune -0.3

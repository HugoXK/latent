#!/bin/sh
# A stand-in for whisper.cpp: `--version` names the build, `--json <file>` prints
# one transcript. No test in this repository runs a real model (#190 B1).
case "$1" in
  --version)
    echo "whisper.cpp 1.7.4-fake"
    exit 0
    ;;
  --json)
    if [ ! -f "$2" ]; then
      echo "no such file: $2" >&2
      exit 2
    fi
    printf '{"text":"a soil biosensor needs a readout","language":"en"}\n'
    exit 0
    ;;
esac
echo "usage: fake-whisper.sh --version | --json <file>" >&2
exit 64

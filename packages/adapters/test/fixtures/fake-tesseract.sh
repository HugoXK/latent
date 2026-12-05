#!/bin/sh
# A stand-in for tesseract: `--version` names the build, `<file> stdout` prints
# one line of text. No test in this repository runs a real OCR model (#190 B1).
case "$1" in
  --version)
    echo "tesseract 5.4.1-fake"
    exit 0
    ;;
esac
if [ ! -f "$1" ]; then
  echo "no such file: $1" >&2
  exit 2
fi
echo "a soil biosensor sketch"

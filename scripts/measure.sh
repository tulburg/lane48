#!/bin/bash
# Measures the model server. Model written code runs here without anyone approving it, so this is
# sandboxed: it can write only to the temporary folder and results/, and reach only this Mac.
# Start the model server first (oMLX cannot run inside this sandbox): Lane48 starts its own, or run
# /Applications/oMLX.app/Contents/MacOS/omlx-cli serve --host 127.0.0.1 --port 8000
set -euo pipefail
cd "$(dirname "$0")/.."
# "suite" first runs the larger task set instead of the speed measurements.
SCRIPT=bench/measure.js
if [ "${1:-}" = suite ]; then SCRIPT=bench/suite.js; shift; fi
# Seatbelt cannot be applied twice. In Auto mode, the tools and the suite's fixed validators
# each apply their own sandbox before starting a command or evaluating a model-written file.
if [ "$SCRIPT" = bench/suite.js ] && [ "${LANE48_AUTO:-0}" = 1 ]; then
  exec bun "$SCRIPT" "$@"
fi
TMP_REAL="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
exec /usr/bin/sandbox-exec -D TMP="$TMP_REAL" -D OUT="$PWD/results" -p '(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(deny file-write*)
(allow file-write* (subpath (param "TMP")) (subpath (param "OUT")) (subpath "/dev"))' bun "$SCRIPT" "$@"

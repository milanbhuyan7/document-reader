#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run build
exec npm start

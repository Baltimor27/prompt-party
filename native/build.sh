#!/bin/sh
set -eu

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
build_dir="$source_dir/../.audio-helper"
bundle="$build_dir/NGGameAudio.app"
executable="$bundle/Contents/MacOS/NGGameAudio"

mkdir -p "$(dirname -- "$executable")" "$build_dir/module-cache"
cp "$source_dir/Info.plist" "$bundle/Contents/Info.plist"
xcrun swiftc -O -module-cache-path "$build_dir/module-cache" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$source_dir/Info.plist" \
  "$source_dir/AudioCapture.swift" -o "$executable"
codesign --force --sign - "$bundle"

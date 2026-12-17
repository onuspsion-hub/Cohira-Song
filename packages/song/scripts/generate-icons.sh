#!/usr/bin/env bash
#
# Generate Song app icons from build-resources/icon.svg.
# Requires ImageMagick and, on macOS, iconutil for the .icns bundle.
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
RESOURCES_DIR="$PROJECT_DIR/build-resources"

echo "Generating Song icons..."
echo "Resources dir: $RESOURCES_DIR"
mkdir -p "$RESOURCES_DIR"

SOURCE_SVG="$RESOURCES_DIR/icon.svg"
if [[ ! -f "$SOURCE_SVG" ]]; then
    echo "ERROR: Missing source icon SVG: $SOURCE_SVG"
    exit 1
fi

if command -v rsvg-convert &> /dev/null; then
    RENDER_PNG() {
        local size="$1"
        local output="$2"
        rsvg-convert -w "$size" -h "$size" "$SOURCE_SVG" -o "$output"
    }
else
    RENDER_PNG() {
        local size="$1"
        local output="$2"
        "${CONVERT_CMD[@]}" -background none -density 512 "$SOURCE_SVG" -resize "${size}x${size}" "$output"
    }
fi

if command -v magick &> /dev/null; then
    CONVERT_CMD=(magick)
elif command -v convert &> /dev/null; then
    CONVERT_CMD=(convert)
else
    echo "ERROR: ImageMagick is required to generate Song icons."
    echo "Install with: brew install imagemagick (macOS) or apt-get install imagemagick (Debian/Ubuntu)."
    exit 1
fi

# For Linux - PNG
echo "Creating icon.png..."
RENDER_PNG 1024 "$RESOURCES_DIR/icon.png"

# For Windows - ICO (multiple sizes)
echo "Creating icon.ico..."
"${CONVERT_CMD[@]}" "$RESOURCES_DIR/icon.png" \
    -define icon:auto-resize=256,128,64,48,32,16 \
    "$RESOURCES_DIR/icon.ico"

# For macOS - ICNS
if [[ "$OSTYPE" == "darwin"* ]]; then
    echo "Creating icon.icns..."
    ICONSET_DIR="$RESOURCES_DIR/icon.iconset"
    rm -rf "$ICONSET_DIR"
    mkdir -p "$ICONSET_DIR"

    RENDER_PNG 16 "$ICONSET_DIR/icon_16x16.png"
    RENDER_PNG 32 "$ICONSET_DIR/icon_16x16@2x.png"
    RENDER_PNG 32 "$ICONSET_DIR/icon_32x32.png"
    RENDER_PNG 64 "$ICONSET_DIR/icon_32x32@2x.png"
    RENDER_PNG 128 "$ICONSET_DIR/icon_128x128.png"
    RENDER_PNG 256 "$ICONSET_DIR/icon_128x128@2x.png"
    RENDER_PNG 256 "$ICONSET_DIR/icon_256x256.png"
    RENDER_PNG 512 "$ICONSET_DIR/icon_256x256@2x.png"
    RENDER_PNG 512 "$ICONSET_DIR/icon_512x512.png"
    RENDER_PNG 1024 "$ICONSET_DIR/icon_512x512@2x.png"

    iconutil -c icns "$ICONSET_DIR" -o "$RESOURCES_DIR/icon.icns"
    rm -rf "$ICONSET_DIR"
else
    echo "Skipping icon.icns generation on non-macOS host."
fi

echo "Icon generation complete!"
echo ""
echo "Generated files:"
ls -lh "$RESOURCES_DIR/" | grep icon

#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

// Ordered dithering for the honeycomb's halos (HoneycombView). A soft glow
// goes in; it comes out as square cells of solid colour, each lit when the
// glow's opacity at the cell's centre beats the 8×8 Bayer threshold there.
// Cells sit on a fixed grid, so a moving glow steps across it like a
// terminal drawing, instead of shimmering.

constant float bayer8[64] = {
     0, 32,  8, 40,  2, 34, 10, 42,
    48, 16, 56, 24, 50, 18, 58, 26,
    12, 44,  4, 36, 14, 46,  6, 38,
    60, 28, 52, 20, 62, 30, 54, 22,
     3, 35, 11, 43,  1, 33,  9, 41,
    51, 19, 59, 27, 49, 17, 57, 25,
    15, 47,  7, 39, 13, 45,  5, 37,
    63, 31, 55, 23, 61, 29, 53, 21
};

[[ stitchable ]] half4 dither(float2 position, SwiftUI::Layer layer, float cell) {
    float2 index = floor(position / cell);
    half4 color = layer.sample((index + 0.5) * cell);
    if (color.a <= 0.004h) {
        return half4(0.0h);
    }
    uint2 p = uint2(fmod(fmod(index, 8.0) + 8.0, 8.0));
    float threshold = (bayer8[p.y * 8 + p.x] + 0.5) / 64.0;
    if (float(color.a) > threshold) {
        // The layer is premultiplied; the cell is the glow's own colour, opaque.
        return half4(color.rgb / color.a, 1.0h);
    }
    return half4(0.0h);
}

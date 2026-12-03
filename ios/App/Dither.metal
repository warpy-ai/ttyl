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

// ---- the launch splash -------------------------------------------------------
//
// LaunchSplash's cover, "Full moon" (docs/designs/splash.html, concept A).
// Pools of mate tint develop from the launch colour in 4 pt cells, a glow of
// cells lights up around ttyl's mark, and once the moon has waxed it opens:
// its cells give way to the hole that home shows through, with a band of the
// tint spectrum on its rim. TtylKit's Splash says when. Each decision is a
// cell's, against the Bayer threshold above shifted by `k`, so two decisions
// in one cell don't share a pattern.

constant float splashCell = 4.0;

// A pool of tint: its slot, its centre (fractions of the screen), its reach
// (a fraction of the screen's height) and the phase of its drift.
struct Pool {
    int slot;
    float2 center;
    float reach;
    float phase;
};

constant Pool pools[6] = {
    {4, float2(0.88, 0.10), 0.42, 0.0}, // violet, top right
    {0, float2(0.08, 0.22), 0.36, 1.3}, // blue, top left
    {5, float2(0.52, 0.47), 0.26, 2.1}, // cyan, behind the mark
    {3, float2(0.04, 0.84), 0.42, 3.4}, // pink, bottom left
    {6, float2(0.96, 0.72), 0.34, 4.2}, // orange, right
    {2, float2(0.62, 1.04), 0.34, 5.0}, // amber, bottom
};

// The rim's spectrum, green to amber by hue, as tint slots.
constant int spectrum[7] = {1, 5, 0, 4, 3, 6, 2};

static float bayer(int2 cell, int k) {
    return (bayer8[((cell.y + 3 * k) & 7) * 8 + ((cell.x + 5 * k) & 7)] + 0.5) / 64.0;
}

// One cell of the field: the strongest pool's tint, dithered against the
// next strongest, and against the background by how strong the pools are.
static half4 field(float2 p, int2 cell, float2 size, float time, float develop,
                   half4 bg, device const half4 *tints) {
    int a = 0, b = 0;
    float wa = 0, wb = 0, sum = 0;
    for (int n = 0; n < 6; n++) {
        Pool q = pools[n];
        float2 drift = float2(0.03 * cos(time * 1.1 + q.phase), 0.025 * sin(time * 0.9 + q.phase));
        float reach = q.reach * size.y;
        float w = exp(-distance_squared(p, (q.center + drift) * size) / (reach * reach));
        sum += w;
        if (w > wa) {
            b = a; wb = wa; a = n; wa = w;
        } else if (w > wb) {
            b = n; wb = w;
        }
    }
    if ((1.0 - exp(-2.2 * sum)) * develop <= bayer(cell, 0)) {
        return bg;
    }
    return tints[pools[wb / (wa + wb) > bayer(cell, 1) * 0.5 + 0.25 ? b : a].slot];
}

// The spectrum at `s`, 0 to 1, dithered between neighbouring tints.
static half4 spectral(float s, int2 cell, device const half4 *tints) {
    float f = saturate(s) * 6.0;
    int k = int(f);
    return tints[spectrum[min(6, k + (f - k > bayer(cell, 2) ? 1 : 0))]];
}

// `opening` is 0 while the mark arrives (the glow) and 1 once the moon opens
// (`radius`, `hole` and `open` from Splash.Frame). `tints` are the nine mate
// tints by slot.
[[ stitchable ]] half4 splash(float2 position, half4 bg, float2 size, float time, float opening,
                              float develop, float glow, float glowReach, half4 glowColor,
                              float2 moon, float radius, float hole, float rim, float open,
                              half4 cream, half4 creamEdge, device const half4 *tints, int count) {
    int2 cell = int2(floor(position / splashCell));
    float2 p = (float2(cell) + 0.5) * splashCell;
    float r = distance(p, moon);
    if (opening > 0.5) {
        if (r < hole) {
            if (1.0 - open <= bayer(cell, 4)) {
                return half4(0.0h);
            }
            return r / radius > bayer(cell, 2) ? creamEdge : cream;
        }
        if (r < hole + rim) {
            float k = (r - hole) / rim;
            return 1.0 - k * 0.7 > bayer(cell, 5) ? spectral(k, cell, tints)
                                                   : field(p, cell, size, time, 1.0, bg, tints);
        }
    } else {
        float d = r / glowReach;
        if (glow * exp(-d * d) > bayer(cell, 3)) {
            return glowColor;
        }
    }
    return field(p, cell, size, time, develop, bg, tints);
}

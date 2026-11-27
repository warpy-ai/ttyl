# DMG installer art

`background.svg` is the source for the window behind the ttyl icon and the
Applications link when the .dmg opens. Tauri reads `background.tiff`
(`bundle.macOS.dmg` in `tauri.conf.json`), which holds a 660×420 picture
and a 1320×840 one for Retina screens.

The layout in `tauri.conf.json` has to match the art: a 660×420 window,
ttyl centred at (170, 190) and Applications at (490, 190), with Finder's
128pt icons and labels beneath them. Keep the middle band clear.

After editing the SVG, render it at 1x and 2x (any browser at 660×420,
device scale 1 and 2) to `background.png` and `background@2x.png`, then on
a Mac:

    tiffutil -cathidpicheck background.png background@2x.png -out background.tiff

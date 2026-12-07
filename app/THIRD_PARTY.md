# Third-party code

## Rare UI

`src/components/rare/` is copied from [Rare UI](https://rareui.com) ([source](https://github.com/swamimalode07/rare-ui)) and changed only where noted in each file (import paths, a `showLabel` prop on the matrix orb, plain-text links, a `renderCode` prop and GitHub-flavoured markdown (parsed by marked, walked through an allowlist) and a cap on per-frame word animations on the streaming response, green and red diff lines in the code block, sources opened through the system browser in the web search, a controlled mode with labels and icons and a `reveal` hook for virtualized sections on the proximity sidebar, and a trigger label, a footer slot, word-start search and ttyl's colours on the model picker). The About tab (menu bar → About ttyl) links to rareui.com, as the license requires. The components are used as part of the app; they are not redistributed on their own.

```text
MIT + Commons Clause License Condition v1.0 + Attribution

Copyright (c) 2026 Swami Malode

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, and distribute the Software as part of an
application, website, or product, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

Attribution Requirement

Any project that ships any part of the Software must credit Rare UI with a
visible link to https://rareui.com, placed where a visitor or user can find it,
such as a site footer, an about page, a credits screen or a README. The credit
and the copyright notice above must not be removed from the source you copied.

Commons Clause Restriction

You may use this Software, including for any commercial purpose, so long as you
do not sell, sublicense, or redistribute the components themselves, whether
alone, in a bundle, or as a ported version.

No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

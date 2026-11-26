//! Tiling for mate boxes: every open box has a place on the screen's free
//! area, and the boxes share it. The layout is columns side by side, each
//! holding one or more boxes stacked top to bottom. Each column and each
//! box in a column has a weight, its share of the space.
//!
//! - A new box takes a share: it gets a column of its own while there is
//!   room for one at the minimum width, otherwise it joins the column with
//!   the fewest boxes. The others shrink to make room.
//! - Dropping a box onto another swaps their places.
//! - Dragging the edge between two neighbours moves the split between them.
//!
//! Each screen has its own tiling ([`Tilings`]): boxes on one screen never
//! make room for boxes on another, and a box dropped on another screen
//! joins that screen's tiling.
//!
//! Pure geometry, no windows, so the shell and the tests share it. The
//! browser demo has the same rules in `app/src/lib/tiling.ts`.

/// A rectangle in logical points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

/// Which edges of a tile border another tile (and so can be dragged).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
pub struct Edges {
    pub left: bool,
    pub right: bool,
    pub top: bool,
    pub bottom: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Left,
    Right,
    Top,
    Bottom,
}

/// Space between tiles.
pub const GAP: f64 = 8.0;
/// No tile gets narrower or shorter than this.
pub const MIN_W: f64 = 320.0;
pub const MIN_H: f64 = 200.0;

#[derive(Debug, Clone, PartialEq)]
struct Cell {
    id: String,
    weight: f64,
}

#[derive(Debug, Clone, PartialEq)]
struct Column {
    weight: f64,
    cells: Vec<Cell>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Tiling {
    cols: Vec<Column>,
}

/// Splits `total` points (less the gaps) by weight.
fn split(start: f64, total: f64, weights: &[f64]) -> Vec<(f64, f64)> {
    let n = weights.len();
    if n == 0 {
        return vec![];
    }
    let free = (total - GAP * (n as f64 - 1.0)).max(0.0);
    let sum: f64 = weights.iter().sum::<f64>().max(f64::EPSILON);
    let mut out = Vec::with_capacity(n);
    let mut at = start;
    for (i, w) in weights.iter().enumerate() {
        // The last one takes whatever rounding left, so tiles meet the edge.
        let len = if i + 1 == n {
            start + total - at
        } else {
            (free * w / sum).round()
        };
        out.push((at, len));
        at += len + GAP;
    }
    out
}

fn mean(ws: impl Iterator<Item = f64>) -> f64 {
    let (sum, n) = ws.fold((0.0, 0), |(s, n), w| (s + w, n + 1));
    if n == 0 {
        1.0
    } else {
        sum / n as f64
    }
}

impl Tiling {
    fn len(&self) -> usize {
        self.cols.iter().map(|c| c.cells.len()).sum()
    }

    pub fn contains(&self, id: &str) -> bool {
        self.find(id).is_some()
    }

    /// The ids, left to right then top to bottom.
    pub fn ids(&self) -> Vec<String> {
        self.cols
            .iter()
            .flat_map(|c| c.cells.iter().map(|x| x.id.clone()))
            .collect()
    }

    fn find(&self, id: &str) -> Option<(usize, usize)> {
        self.cols
            .iter()
            .enumerate()
            .find_map(|(ci, c)| c.cells.iter().position(|x| x.id == id).map(|ri| (ci, ri)))
    }

    /// How many columns fit across `area` at the minimum width.
    fn max_cols(area: Rect) -> usize {
        (((area.w + GAP) / (MIN_W + GAP)).floor() as usize).max(1)
    }

    /// Gives a new box a place. Does nothing if it already has one.
    pub fn insert(&mut self, id: &str, area: Rect) {
        if self.contains(id) {
            return;
        }
        if self.cols.len() < Self::max_cols(area) {
            // A column of its own, with an even share of the width.
            let weight = mean(self.cols.iter().map(|c| c.weight));
            self.cols.push(Column {
                weight,
                cells: vec![Cell {
                    id: id.to_owned(),
                    weight: 1.0,
                }],
            });
            return;
        }
        // The column with the fewest boxes; the rightmost on a tie, so
        // the screen fills from the right, away from the mate dock.
        let col = self
            .cols
            .iter_mut()
            .rev()
            .min_by_key(|c| c.cells.len())
            .expect("max_cols is at least one");
        let weight = mean(col.cells.iter().map(|c| c.weight));
        col.cells.push(Cell {
            id: id.to_owned(),
            weight,
        });
    }

    /// Takes a box out; its neighbours grow into the space.
    pub fn remove(&mut self, id: &str) -> bool {
        let Some((ci, ri)) = self.find(id) else {
            return false;
        };
        self.cols[ci].cells.remove(ri);
        if self.cols[ci].cells.is_empty() {
            self.cols.remove(ci);
        }
        true
    }

    /// Swaps two boxes' places (their sizes stay with the places).
    pub fn swap(&mut self, a: &str, b: &str) -> bool {
        let (Some((ac, ar)), Some((bc, br))) = (self.find(a), self.find(b)) else {
            return false;
        };
        if (ac, ar) == (bc, br) {
            return false;
        }
        let a_id = std::mem::take(&mut self.cols[ac].cells[ar].id);
        let b_id = std::mem::replace(&mut self.cols[bc].cells[br].id, a_id);
        self.cols[ac].cells[ar].id = b_id;
        true
    }

    /// The smallest area that still fits every box at the minimum size.
    pub fn min_size(&self) -> (f64, f64) {
        let fit = |n: usize, min: f64| n as f64 * (min + GAP) - GAP;
        let cols = self.cols.len().max(1);
        let rows = self.cols.iter().map(|c| c.cells.len()).max().unwrap_or(1);
        (fit(cols, MIN_W), fit(rows, MIN_H))
    }

    /// Puts `to` in `from`'s place, keeping the place's size.
    fn rename(&mut self, from: &str, to: &str) -> bool {
        let Some((c, r)) = self.find(from) else {
            return false;
        };
        self.cols[c].cells[r].id = to.to_owned();
        true
    }

    /// Even shares for everyone.
    pub fn balance(&mut self) {
        for c in &mut self.cols {
            c.weight = 1.0;
            for x in &mut c.cells {
                x.weight = 1.0;
            }
        }
    }

    /// Makes `id`'s column `dw` points wider (narrower when negative),
    /// taking the room from the other columns in proportion to their
    /// width; none goes under [`MIN_W`]. Used when a box opens or closes
    /// its side panel. Returns whether anything changed.
    pub fn widen(&mut self, id: &str, area: Rect, dw: f64) -> bool {
        let Some((ci, _)) = self.find(id) else {
            return false;
        };
        let ws: Vec<f64> = self.cols.iter().map(|c| c.weight).collect();
        let widths: Vec<f64> = split(area.x, area.w, &ws).iter().map(|s| s.1).collect();
        if widths.len() < 2 {
            return false;
        }
        let others: f64 = widths
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != ci)
            .map(|(_, w)| w)
            .sum();
        let spare: f64 = widths
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != ci)
            .map(|(_, w)| (w - MIN_W).max(0.0))
            .sum();
        // Growing takes at most what the others can spare; shrinking stops
        // at the minimum.
        let dw = if dw >= 0.0 {
            dw.min(spare)
        } else {
            dw.max(MIN_W - widths[ci])
        };
        if dw.abs() < 1.0 {
            return false;
        }
        let mut next = widths.clone();
        next[ci] += dw;
        for (i, w) in next.iter_mut().enumerate() {
            if i == ci {
                continue;
            }
            if dw > 0.0 {
                // Each gives in proportion to what it can spare.
                let can = (widths[i] - MIN_W).max(0.0);
                *w -= if spare > 0.0 { dw * can / spare } else { 0.0 };
            } else {
                *w -= dw * widths[i] / others.max(f64::EPSILON);
            }
        }
        for (c, w) in self.cols.iter_mut().zip(next) {
            c.weight = w.max(1.0);
        }
        true
    }

    /// Every box's place inside `area`.
    pub fn rects(&self, area: Rect) -> Vec<(String, Rect)> {
        let ws: Vec<f64> = self.cols.iter().map(|c| c.weight).collect();
        let mut out = Vec::with_capacity(self.len());
        for (col, (x, w)) in self.cols.iter().zip(split(area.x, area.w, &ws)) {
            let hs: Vec<f64> = col.cells.iter().map(|c| c.weight).collect();
            for (cell, (y, h)) in col.cells.iter().zip(split(area.y, area.h, &hs)) {
                out.push((cell.id.clone(), Rect { x, y, w, h }));
            }
        }
        out
    }

    pub fn rect(&self, id: &str, area: Rect) -> Option<Rect> {
        self.rects(area)
            .into_iter()
            .find_map(|(i, r)| (i == id).then_some(r))
    }

    /// The box whose place holds the point, other than `except`.
    pub fn hit(&self, area: Rect, x: f64, y: f64, except: &str) -> Option<String> {
        self.rects(area)
            .into_iter()
            .find(|(id, r)| id != except && r.contains(x, y))
            .map(|(id, _)| id)
    }

    pub fn edges(&self, id: &str) -> Edges {
        let Some((ci, ri)) = self.find(id) else {
            return Edges::default();
        };
        Edges {
            left: ci > 0,
            right: ci + 1 < self.cols.len(),
            top: ri > 0,
            bottom: ri + 1 < self.cols[ci].cells.len(),
        }
    }

    /// Moves the split on `edge` of `id`'s tile to the point (x for a
    /// left or right edge, y for top or bottom), keeping both sides at
    /// least the minimum size. Returns whether anything changed.
    pub fn resize(&mut self, area: Rect, id: &str, edge: Edge, x: f64, y: f64) -> bool {
        let Some((ci, ri)) = self.find(id) else {
            return false;
        };
        match edge {
            Edge::Left | Edge::Right => {
                let Some(a) = (if edge == Edge::Left {
                    ci.checked_sub(1)
                } else {
                    Some(ci)
                }) else {
                    return false;
                };
                if a + 1 >= self.cols.len() {
                    return false;
                }
                let ws: Vec<f64> = self.cols.iter().map(|c| c.weight).collect();
                let spans = split(area.x, area.w, &ws);
                let (start, _) = spans[a];
                let (b_start, b_len) = spans[a + 1];
                let pair = b_start + b_len - start - GAP;
                let left = (x - GAP / 2.0 - start)
                    .clamp(MIN_W.min(pair / 2.0), (pair - MIN_W).max(pair / 2.0));
                let total = self.cols[a].weight + self.cols[a + 1].weight;
                let new_a = total * left / pair;
                if (new_a - self.cols[a].weight).abs() < 1e-9 {
                    return false;
                }
                self.cols[a].weight = new_a;
                self.cols[a + 1].weight = total - new_a;
                true
            }
            Edge::Top | Edge::Bottom => {
                let Some(a) = (if edge == Edge::Top {
                    ri.checked_sub(1)
                } else {
                    Some(ri)
                }) else {
                    return false;
                };
                let col = &mut self.cols[ci];
                if a + 1 >= col.cells.len() {
                    return false;
                }
                let ws: Vec<f64> = col.cells.iter().map(|c| c.weight).collect();
                let spans = split(area.y, area.h, &ws);
                let (start, _) = spans[a];
                let (b_start, b_len) = spans[a + 1];
                let pair = b_start + b_len - start - GAP;
                let top = (y - GAP / 2.0 - start)
                    .clamp(MIN_H.min(pair / 2.0), (pair - MIN_H).max(pair / 2.0));
                let total = col.cells[a].weight + col.cells[a + 1].weight;
                let new_a = total * top / pair;
                if (new_a - col.cells[a].weight).abs() < 1e-9 {
                    return false;
                }
                col.cells[a].weight = new_a;
                col.cells[a + 1].weight = total - new_a;
                true
            }
        }
    }
}

/// One tiling per screen, keyed by the shell's name for the screen. A box
/// is in at most one of them.
#[derive(Debug, Clone, Default)]
pub struct Tilings {
    screens: Vec<(String, Tiling)>,
}

impl Tilings {
    /// The screen whose tiling holds the box.
    pub fn screen_of(&self, id: &str) -> Option<&str> {
        self.screens
            .iter()
            .find(|(_, t)| t.contains(id))
            .map(|(k, _)| k.as_str())
    }

    pub fn contains(&self, id: &str) -> bool {
        self.screen_of(id).is_some()
    }

    /// Every box, screen by screen.
    pub fn ids(&self) -> Vec<String> {
        self.screens.iter().flat_map(|(_, t)| t.ids()).collect()
    }

    /// The screens that hold boxes.
    pub fn screens(&self) -> Vec<String> {
        self.screens.iter().map(|(k, _)| k.clone()).collect()
    }

    pub fn get(&self, screen: &str) -> Option<&Tiling> {
        self.screens
            .iter()
            .find(|(k, _)| k == screen)
            .map(|(_, t)| t)
    }

    /// The tiling that holds the box.
    pub fn of(&self, id: &str) -> Option<&Tiling> {
        self.screens
            .iter()
            .find(|(_, t)| t.contains(id))
            .map(|(_, t)| t)
    }

    pub fn of_mut(&mut self, id: &str) -> Option<&mut Tiling> {
        self.screens
            .iter_mut()
            .find(|(_, t)| t.contains(id))
            .map(|(_, t)| t)
    }

    /// Gives a box a place on `screen`. Does nothing if it has one anywhere.
    pub fn insert(&mut self, screen: &str, id: &str, area: Rect) {
        if self.contains(id) {
            return;
        }
        match self.screens.iter_mut().find(|(k, _)| k == screen) {
            Some((_, t)) => t.insert(id, area),
            None => {
                let mut t = Tiling::default();
                t.insert(id, area);
                self.screens.push((screen.to_owned(), t));
            }
        }
    }

    /// Takes a box out; its neighbours on that screen grow into the space.
    pub fn remove(&mut self, id: &str) -> bool {
        let removed = self.screens.iter_mut().any(|(_, t)| t.remove(id));
        self.screens.retain(|(_, t)| !t.cols.is_empty());
        removed
    }

    /// Moves a box to another screen, where it takes a share. Returns
    /// whether it moved.
    pub fn move_to(&mut self, id: &str, screen: &str, area: Rect) -> bool {
        if self.screen_of(id).is_none_or(|k| k == screen) {
            return false;
        }
        self.remove(id);
        self.insert(screen, id, area);
        true
    }

    /// Swaps two boxes' places, on one screen or across two.
    pub fn swap(&mut self, a: &str, b: &str) -> bool {
        let (Some(ka), Some(kb)) = (self.screen_of(a), self.screen_of(b)) else {
            return false;
        };
        if ka == kb {
            return self.of_mut(a).is_some_and(|t| t.swap(a, b));
        }
        // Through a name no box has, so neither rename finds the other.
        const HOLE: &str = "\u{0}swap";
        for (from, to) in [(a, HOLE), (b, a), (HOLE, b)] {
            if let Some(t) = self.of_mut(from) {
                t.rename(from, to);
            }
        }
        true
    }

    pub fn balance(&mut self) {
        for (_, t) in &mut self.screens {
            t.balance();
        }
    }

    pub fn clear(&mut self) {
        self.screens.clear();
    }
}

/// The motion curve for boxes moving to a new place: Hyprland's popular
/// `bezier = 0.05, 0.9, 0.1, 1.05`. Fast off the mark, then a long soft
/// landing with a hint of overshoot. `t` and the result run 0 to 1.
pub fn ease(t: f64) -> f64 {
    const X1: f64 = 0.05;
    const Y1: f64 = 0.9;
    const X2: f64 = 0.1;
    const Y2: f64 = 1.05;
    if t <= 0.0 {
        return 0.0;
    }
    if t >= 1.0 {
        return 1.0;
    }
    let bez = |a: f64, b: f64, s: f64| {
        let u = 1.0 - s;
        3.0 * u * u * s * a + 3.0 * u * s * s * b + s * s * s
    };
    // Find s where x(s) = t by bisection (x is increasing), then read y.
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..40 {
        let mid = (lo + hi) / 2.0;
        if bez(X1, X2, mid) < t {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    bez(Y1, Y2, (lo + hi) / 2.0)
}

/// Where a new box starts before it grows into `place`: 85% of its size,
/// centred.
pub fn pop_in(place: Rect) -> Rect {
    let (w, h) = (place.w * 0.85, place.h * 0.85);
    Rect {
        x: place.x + (place.w - w) / 2.0,
        y: place.y + (place.h - h) / 2.0,
        w,
        h,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn widen_takes_room_from_the_others_and_gives_it_back() {
        let area = Rect {
            x: 0.0,
            y: 0.0,
            w: 1216.0,
            h: 800.0,
        };
        let mut t = Tiling::default();
        for id in ["a", "b", "c"] {
            t.insert(id, area);
        }
        let w = |t: &Tiling, id: &str| t.rect(id, area).unwrap().w;
        assert_eq!(w(&t, "a"), 400.0);
        assert!(t.widen("a", area, 360.0));
        // b and c had 80 each to spare.
        assert_eq!(w(&t, "a"), 560.0);
        assert_eq!(w(&t, "b"), 320.0);
        assert!(t.widen("a", area, -360.0));
        assert_eq!(w(&t, "a"), 320.0, "never under the minimum");
        let mut one = Tiling::default();
        one.insert("a", area);
        assert!(
            !one.widen("a", area, 360.0),
            "a lone box already has the screen"
        );
    }

    use super::*;

    const AREA: Rect = Rect {
        x: 172.0,
        y: 37.0,
        w: 1256.0,
        h: 700.0,
    };

    fn tiling(ids: &[&str]) -> Tiling {
        let mut t = Tiling::default();
        for id in ids {
            t.insert(id, AREA);
        }
        t
    }

    #[test]
    fn the_curve_starts_fast_and_lands_softly() {
        assert_eq!(ease(0.0), 0.0);
        assert_eq!(ease(1.0), 1.0);
        // Most of the way there a fifth of the way in.
        assert!(ease(0.2) > 0.75, "{}", ease(0.2));
        // A small overshoot, never a big one.
        let peak = (1..100).map(|i| ease(i as f64 / 100.0)).fold(0.0, f64::max);
        assert!(peak > 1.0 && peak < 1.03, "{peak}");
    }

    #[test]
    fn a_new_box_pops_in_from_the_middle_of_its_place() {
        let p = pop_in(AREA);
        assert!((p.x + p.w / 2.0 - (AREA.x + AREA.w / 2.0)).abs() < 1e-9);
        assert!((p.w - AREA.w * 0.85).abs() < 1e-9);
    }

    #[test]
    fn one_box_fills_the_area() {
        let t = tiling(&["a"]);
        assert_eq!(t.rects(AREA), vec![("a".into(), AREA)]);
    }

    #[test]
    fn new_boxes_open_side_by_side_and_share_the_width() {
        let t = tiling(&["a", "b", "c"]);
        let r = t.rects(AREA);
        assert_eq!(r.len(), 3);
        let widths: Vec<f64> = r.iter().map(|(_, r)| r.w).collect();
        assert!(
            widths.iter().all(|w| (w - widths[0]).abs() <= 1.0),
            "{widths:?}"
        );
        // They tile the width exactly, gaps included.
        assert_eq!(r[0].1.x, AREA.x);
        assert_eq!(r[2].1.x + r[2].1.w, AREA.x + AREA.w);
        assert_eq!(r[1].1.x, r[0].1.x + r[0].1.w + GAP);
        assert!(r.iter().all(|(_, x)| x.h == AREA.h));
    }

    #[test]
    fn past_the_minimum_width_boxes_stack_in_the_emptiest_column() {
        // 1256 points fits three 320-point columns.
        let t = tiling(&["a", "b", "c", "d", "e"]);
        let r = t.rects(AREA);
        let xs: Vec<f64> = r.iter().map(|(_, r)| r.x).collect();
        let distinct: std::collections::BTreeSet<i64> = xs.iter().map(|x| *x as i64).collect();
        assert_eq!(distinct.len(), 3);
        // The fourth went right, the fifth to the middle.
        assert_eq!(t.ids(), vec!["a", "b", "e", "c", "d"]);
        let d = t.rect("d", AREA).unwrap();
        let c = t.rect("c", AREA).unwrap();
        assert_eq!(c.x, d.x);
        assert_eq!(d.y, c.y + c.h + GAP);
        assert_eq!(d.y + d.h, AREA.y + AREA.h);
        assert!(r.iter().all(|(_, x)| x.w >= MIN_W));
    }

    #[test]
    fn closing_a_box_gives_its_space_back() {
        let mut t = tiling(&["a", "b"]);
        assert!(t.remove("b"));
        assert_eq!(t.rects(AREA), vec![("a".into(), AREA)]);
        assert!(!t.remove("b"));
    }

    #[test]
    fn dropping_one_box_on_another_swaps_their_places() {
        let mut t = tiling(&["a", "b", "c"]);
        let (a, c) = (t.rect("a", AREA).unwrap(), t.rect("c", AREA).unwrap());
        assert!(t.swap("a", "c"));
        assert_eq!(t.rect("c", AREA).unwrap(), a);
        assert_eq!(t.rect("a", AREA).unwrap(), c);
        assert!(!t.swap("a", "a"));
        assert!(!t.swap("a", "zz"));
    }

    #[test]
    fn hit_finds_the_box_under_the_pointer() {
        let t = tiling(&["a", "b"]);
        let b = t.rect("b", AREA).unwrap();
        assert_eq!(t.hit(AREA, b.x + 5.0, b.y + 5.0, "a"), Some("b".into()));
        assert_eq!(t.hit(AREA, b.x + 5.0, b.y + 5.0, "b"), None);
        assert_eq!(t.hit(AREA, 0.0, 0.0, "a"), None);
    }

    #[test]
    fn dragging_an_edge_moves_the_split() {
        let mut t = tiling(&["a", "b"]);
        assert_eq!(
            t.edges("a"),
            Edges {
                right: true,
                ..Default::default()
            }
        );
        let target = AREA.x + 800.0;
        assert!(t.resize(AREA, "a", Edge::Right, target, 0.0));
        let a = t.rect("a", AREA).unwrap();
        let b = t.rect("b", AREA).unwrap();
        assert!((a.x + a.w + GAP / 2.0 - target).abs() <= 1.0, "{a:?}");
        assert_eq!(b.x, a.x + a.w + GAP);
        assert_eq!(b.x + b.w, AREA.x + AREA.w);
        // The same split from the other side.
        assert!(t.resize(AREA, "b", Edge::Left, AREA.x + 500.0, 0.0));
        assert!((t.rect("a", AREA).unwrap().w - (500.0 - GAP / 2.0)).abs() <= 1.0);
        // Outer edges don't move.
        assert!(!t.resize(AREA, "a", Edge::Left, AREA.x + 50.0, 0.0));
    }

    #[test]
    fn a_split_never_squeezes_a_box_below_the_minimum() {
        let mut t = tiling(&["a", "b"]);
        t.resize(AREA, "a", Edge::Right, AREA.x + 5000.0, 0.0);
        assert_eq!(t.rect("b", AREA).unwrap().w, MIN_W);
        t.resize(AREA, "a", Edge::Right, 0.0, 0.0);
        assert_eq!(t.rect("a", AREA).unwrap().w, MIN_W);
    }

    #[test]
    fn min_size_fits_every_box() {
        let t = tiling(&["a", "b", "c", "d"]);
        // Three columns, one of them two high.
        assert_eq!(t.min_size(), (3.0 * MIN_W + 2.0 * GAP, 2.0 * MIN_H + GAP));
        assert_eq!(Tiling::default().min_size(), (MIN_W, MIN_H));
    }

    #[test]
    fn rows_resize_inside_their_column() {
        let mut t = tiling(&["a", "b", "c", "d"]);
        // d stacked under c.
        assert!(t.edges("d").top && t.edges("c").bottom);
        let target = AREA.y + 450.0;
        assert!(t.resize(AREA, "d", Edge::Top, 0.0, target));
        let c = t.rect("c", AREA).unwrap();
        assert!((c.y + c.h + GAP / 2.0 - target).abs() <= 1.0);
        // Other columns are untouched.
        assert_eq!(t.rect("a", AREA).unwrap().h, AREA.h);
    }

    const SECOND: Rect = Rect {
        x: 1452.0,
        y: 12.0,
        w: 1896.0,
        h: 1000.0,
    };

    #[test]
    fn each_screen_tiles_on_its_own() {
        let mut t = Tilings::default();
        t.insert("left", "a", AREA);
        t.insert("left", "b", AREA);
        t.insert("right", "c", SECOND);
        assert_eq!(t.screen_of("c"), Some("right"));
        // c fills the second screen; a and b share the first.
        assert_eq!(t.of("c").unwrap().rect("c", SECOND), Some(SECOND));
        assert_eq!(t.of("a").unwrap().ids(), vec!["a", "b"]);
        // Inserting again elsewhere does nothing.
        t.insert("right", "a", SECOND);
        assert_eq!(t.screen_of("a"), Some("left"));
    }

    #[test]
    fn a_box_moved_to_another_screen_leaves_room_behind() {
        let mut t = Tilings::default();
        t.insert("left", "a", AREA);
        t.insert("left", "b", AREA);
        assert!(t.move_to("b", "right", SECOND));
        assert_eq!(t.of("a").unwrap().rect("a", AREA), Some(AREA));
        assert_eq!(t.of("b").unwrap().rect("b", SECOND), Some(SECOND));
        assert!(!t.move_to("b", "right", SECOND));
        // The last box leaving a screen drops that screen's tiling.
        assert!(t.move_to("a", "right", SECOND));
        assert_eq!(t.screens(), vec!["right".to_owned()]);
    }

    #[test]
    fn boxes_swap_across_screens() {
        let mut t = Tilings::default();
        t.insert("left", "a", AREA);
        t.insert("left", "b", AREA);
        t.insert("right", "c", SECOND);
        let b = t.of("b").unwrap().rect("b", AREA);
        assert!(t.swap("b", "c"));
        assert_eq!(t.screen_of("b"), Some("right"));
        assert_eq!(t.screen_of("c"), Some("left"));
        assert_eq!(t.of("c").unwrap().rect("c", AREA), b);
        assert!(t.swap("a", "c"));
        assert_eq!(t.of("a").unwrap().ids(), vec!["c", "a"]);
        assert!(!t.swap("a", "zz"));
    }

    #[test]
    fn a_new_box_takes_an_even_share_after_a_resize() {
        let mut t = tiling(&["a", "b"]);
        t.resize(AREA, "a", Edge::Right, AREA.x + 900.0, 0.0);
        t.insert("c", AREA);
        let w = t.rect("c", AREA).unwrap().w;
        // A third of the width, give or take, while a and b keep their ratio.
        assert!((w - (AREA.w - 2.0 * GAP) / 3.0).abs() < 2.0, "{w}");
        let (a, b) = (t.rect("a", AREA).unwrap().w, t.rect("b", AREA).unwrap().w);
        assert!(a > b);
        t.balance();
        let (a, b) = (t.rect("a", AREA).unwrap().w, t.rect("b", AREA).unwrap().w);
        assert!((a - b).abs() <= 1.0);
    }
}

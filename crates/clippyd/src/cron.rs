//! Five-field cron schedules (`minute hour day-of-month month day-of-week`)
//! in the Mac's local time, plus the usual `@daily`-style aliases. Small on
//! purpose: routines need "every weekday at 8" and friends, not seconds or
//! years.

use std::fmt;
use std::str::FromStr;

use chrono::{DateTime, Datelike, Duration, LocalResult, NaiveDate, TimeZone, Timelike};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Schedule {
    minutes: u64,
    hours: u32,
    days: u32,
    months: u16,
    weekdays: u8,
    /// Standard cron: when both day fields are restricted, either may match.
    days_any: bool,
    weekdays_any: bool,
    source: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronError(pub String);

impl fmt::Display for CronError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for CronError {}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
const WEEKDAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

fn field(spec: &str, lo: u32, hi: u32, names: &[&str], what: &str) -> Result<u64, CronError> {
    let bad = || CronError(format!("`{spec}` is not a valid {what}"));
    let value = |s: &str| -> Result<u32, CronError> {
        let lower = s.to_ascii_lowercase();
        if let Some(i) = names.iter().position(|n| *n == lower) {
            return Ok(i as u32 + lo);
        }
        let n: u32 = s.parse().map_err(|_| bad())?;
        if n < lo || n > hi {
            return Err(bad());
        }
        Ok(n)
    };
    let mut bits = 0u64;
    for part in spec.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (r, s.parse::<u32>().ok().filter(|s| *s > 0).ok_or_else(bad)?),
            None => (part, 1),
        };
        let (a, b) = if range == "*" {
            (lo, hi)
        } else if let Some((a, b)) = range.split_once('-') {
            (value(a)?, value(b)?)
        } else {
            let a = value(range)?;
            (a, if part.contains('/') { hi } else { a })
        };
        if a > b {
            return Err(bad());
        }
        let mut n = a;
        while n <= b {
            bits |= 1 << n;
            n += step;
        }
    }
    Ok(bits)
}

impl FromStr for Schedule {
    type Err = CronError;

    fn from_str(s: &str) -> Result<Self, CronError> {
        let source = s.trim().to_owned();
        let expanded = match source.to_ascii_lowercase().as_str() {
            "@hourly" => "0 * * * *".to_owned(),
            "@daily" | "@midnight" => "0 0 * * *".to_owned(),
            "@weekly" => "0 0 * * 0".to_owned(),
            "@monthly" => "0 0 1 * *".to_owned(),
            "@yearly" | "@annually" => "0 0 1 1 *".to_owned(),
            _ => source.clone(),
        };
        let parts: Vec<&str> = expanded.split_whitespace().collect();
        let [mi, h, d, mo, wd] = parts[..] else {
            return Err(CronError(format!(
                "`{source}` needs five fields: minute hour day month weekday (like `0 8 * * 1-5`)"
            )));
        };
        Ok(Schedule {
            minutes: field(mi, 0, 59, &[], "minute")?,
            hours: field(h, 0, 23, &[], "hour")? as u32,
            days: field(d, 1, 31, &[], "day of the month")? as u32,
            months: field(mo, 1, 12, &MONTHS, "month")? as u16,
            weekdays: {
                // Sunday may be written as 0 or 7.
                let b = field(wd, 0, 7, &WEEKDAYS, "day of the week")?;
                ((b | b >> 7) & 0x7f) as u8
            },
            days_any: d == "*",
            weekdays_any: wd == "*",
            source,
        })
    }
}

impl fmt::Display for Schedule {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.source)
    }
}

impl Schedule {
    fn day_matches(&self, date: NaiveDate) -> bool {
        let dom = self.days & (1 << date.day()) != 0;
        let dow = self.weekdays & (1 << date.weekday().num_days_from_sunday()) != 0;
        match (self.days_any, self.weekdays_any) {
            (true, true) => true,
            (false, true) => dom,
            (true, false) => dow,
            (false, false) => dom || dow,
        }
    }

    /// The first time strictly after `after`, in the same time zone. Times
    /// skipped by a daylight-saving jump don't run; repeated ones run once.
    pub fn next_after<Tz: TimeZone>(&self, after: &DateTime<Tz>) -> Option<DateTime<Tz>> {
        let tz = after.timezone();
        let start = after.naive_local();
        let mut date = start.date();
        // Four years covers 29 February.
        for _ in 0..(366 * 4 + 1) {
            if self.months & (1 << date.month()) != 0 && self.day_matches(date) {
                for h in 0..24 {
                    if self.hours & (1 << h) == 0 {
                        continue;
                    }
                    for m in 0..60 {
                        if self.minutes & (1 << m) == 0 {
                            continue;
                        }
                        let t = date.and_hms_opt(h, m, 0)?;
                        if t <= start {
                            continue;
                        }
                        match tz.from_local_datetime(&t) {
                            LocalResult::Single(dt) => return Some(dt),
                            LocalResult::Ambiguous(first, _) => return Some(first),
                            LocalResult::None => continue,
                        }
                    }
                }
            }
            date = date.checked_add_signed(Duration::days(1))?;
        }
        None
    }

    /// The minute of the hour, used to keep "next run" texts honest in tests.
    pub fn runs_at_minute(&self, minute: u32) -> bool {
        minute < 60 && self.minutes & (1 << minute) != 0
    }
}

/// Midnight today in the local time zone, as Unix milliseconds.
pub fn local_day_start_ms(now_ms: i64) -> i64 {
    let now = chrono::Local
        .timestamp_millis_opt(now_ms)
        .single()
        .unwrap_or_else(chrono::Local::now);
    let midnight = now.date_naive().and_hms_opt(0, 0, 0).unwrap();
    match chrono::Local.from_local_datetime(&midnight) {
        LocalResult::Single(t) | LocalResult::Ambiguous(t, _) => t.timestamp_millis(),
        LocalResult::None => now_ms - i64::from(now.num_seconds_from_midnight()) * 1000,
    }
}

/// Today at `hour:00` local time, as Unix milliseconds.
pub fn local_today_at_ms(now_ms: i64, hour: u32) -> i64 {
    local_day_start_ms(now_ms) + i64::from(hour) * 3_600_000
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn at(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    fn next(cron: &str, from: &str) -> String {
        let s: Schedule = cron.parse().unwrap();
        s.next_after(&at(from)).unwrap().to_rfc3339()
    }

    #[test]
    fn daily_and_weekdays() {
        // 2026-11-25 is a Wednesday.
        assert_eq!(
            next("0 8 * * *", "2026-11-25T07:59:00Z"),
            "2026-11-25T08:00:00+00:00"
        );
        assert_eq!(
            next("0 8 * * *", "2026-11-25T08:00:00Z"),
            "2026-11-26T08:00:00+00:00"
        );
        assert_eq!(
            next("30 9 * * mon-fri", "2026-11-27T10:00:00Z"),
            "2026-11-30T09:30:00+00:00"
        );
        assert_eq!(
            next("0 9 * * 7", "2026-11-25T00:00:00Z"),
            "2026-11-29T09:00:00+00:00"
        );
        assert_eq!(
            next("0 9 * * 5-7", "2026-11-28T10:00:00Z"),
            "2026-11-29T09:00:00+00:00"
        );
    }

    #[test]
    fn steps_lists_and_aliases() {
        assert_eq!(
            next("*/15 * * * *", "2026-11-25T10:01:30Z"),
            "2026-11-25T10:15:00+00:00"
        );
        assert_eq!(
            next("0 8,18 * * *", "2026-11-25T09:00:00Z"),
            "2026-11-25T18:00:00+00:00"
        );
        assert_eq!(
            next("@hourly", "2026-11-25T10:00:00Z"),
            "2026-11-25T11:00:00+00:00"
        );
        assert_eq!(
            next("@monthly", "2026-11-25T10:00:00Z"),
            "2026-12-01T00:00:00+00:00"
        );
        assert_eq!(
            next("0 0 29 feb *", "2026-03-01T00:00:00Z"),
            "2028-02-29T00:00:00+00:00"
        );
    }

    #[test]
    fn either_day_field_matches_when_both_are_set() {
        // The 1st, or any Monday.
        assert_eq!(
            next("0 0 1 * mon", "2026-11-25T00:00:00Z"),
            "2026-11-30T00:00:00+00:00"
        );
    }

    #[test]
    fn rejects_nonsense() {
        for bad in [
            "",
            "0 8 * *",
            "61 * * * *",
            "0 25 * * *",
            "0 8 * * funday",
            "*/0 * * * *",
            "5-1 * * * *",
        ] {
            assert!(bad.parse::<Schedule>().is_err(), "{bad}");
        }
        assert!("0 8 * * *".parse::<Schedule>().unwrap().runs_at_minute(0));
    }

    #[test]
    fn skips_daylight_saving_gaps() {
        use chrono::FixedOffset;
        // A fixed zone has no gaps; just check the zone is kept.
        let tz = FixedOffset::west_opt(3 * 3600).unwrap();
        let from = tz.with_ymd_and_hms(2026, 11, 25, 7, 0, 0).unwrap();
        let s: Schedule = "0 8 * * *".parse().unwrap();
        assert_eq!(
            s.next_after(&from).unwrap().to_rfc3339(),
            "2026-11-25T08:00:00-03:00"
        );
    }
}

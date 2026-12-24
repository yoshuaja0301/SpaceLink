//! The summaries under a column: the fourteen every base has.
//!
//! Values of the wrong kind are passed over, so one `unknown` among the prices
//! does not spoil their sum. With no value left there is nothing to say, except
//! for a count, which is then 0.

use std::collections::HashSet;

use crate::dates::{Zone, date_minus_date};
use crate::value::{Date, Value, as_numeric, shown};

/// 0.1 and 0.2 make 0.3 here: the last digits a computer cannot keep are left off.
fn tidy(value: f64) -> f64 {
    if !value.is_finite() {
        return value;
    }
    // All digits there are. JavaScript goes up from the middle between two, and Rust to the even one.
    let digits = format!("{value:.800e}");
    let after = digits.trim_start_matches('-').split('e').next().and_then(|digits| digits.get(16..));
    let halfway = after.is_some_and(|rest| rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0'));
    let value = match halfway {
        true if value > 0.0 => value.next_up(),
        true => value.next_down(),
        false => value,
    };
    // Plus nothing: no minus zero.
    format!("{value:.14e}").parse::<f64>().unwrap_or(value) + 0.0
}

fn sum(numbers: &[f64]) -> f64 {
    numbers.iter().fold(0.0, |total, one| total + one)
}

fn lowest(numbers: &[f64]) -> f64 {
    numbers.iter().copied().fold(f64::INFINITY, f64::min)
}

fn highest(numbers: &[f64]) -> f64 {
    numbers.iter().copied().fold(f64::NEG_INFINITY, f64::max)
}

fn median(numbers: &[f64]) -> f64 {
    let mut sorted = numbers.to_vec();
    sorted.sort_by(f64::total_cmp);
    let middle = sorted.len() / 2;
    if sorted.len() % 2 == 1 { sorted[middle] } else { (sorted[middle - 1] + sorted[middle]) / 2.0 }
}

/// Of the whole, not of a sample: the notes shown are all there are.
fn deviation(numbers: &[f64]) -> f64 {
    let count = numbers.len() as f64;
    let mean = sum(numbers) / count;
    let squares: Vec<f64> = numbers.iter().map(|one| (one - mean) * (one - mean)).collect();
    (sum(&squares) / count).sqrt()
}

fn of_numbers(name: &str) -> Option<fn(&[f64]) -> f64> {
    Some(match name {
        "Average" => |numbers| sum(numbers) / numbers.len() as f64,
        "Min" => lowest,
        "Max" => highest,
        "Sum" => sum,
        "Range" => |numbers| highest(numbers) - lowest(numbers),
        "Median" => median,
        "Stddev" => deviation,
        _ => return None,
    })
}

/// One of the fourteen over the values of a column; nothing when there is none of that name.
pub(crate) fn summarize(name: &str, values: &[Value], zone: Zone) -> Option<Value> {
    let count =
        |test: fn(&Value) -> bool| Some(Value::Number(values.iter().filter(|value| test(value)).count() as f64));
    match name {
        "Checked" => return count(|value| matches!(value, Value::Bool(true))),
        "Unchecked" => return count(|value| matches!(value, Value::Bool(false))),
        "Empty" => return count(Value::is_empty),
        "Filled" => return count(|value| !value.is_empty()),
        "Unique" => {
            // The number 3 and the text "3" look the same and are not.
            let filled = values.iter().filter(|value| !value.is_empty());
            let different: HashSet<_> = filled.map(|value| (value.kind().word(), shown(value, zone))).collect();
            return Some(Value::Number(different.len() as f64));
        }
        _ => {}
    }

    if let Some(compute) = of_numbers(name) {
        // A formula that ends in `toFixed(2)` gives texts, and those columns are the ones people sum up.
        let numbers = values.iter().filter_map(|value| match value {
            Value::Number(number) => Some(*number),
            Value::Text(text) => as_numeric(text),
            _ => None,
        });
        let numbers: Vec<f64> = numbers.filter(|number| number.is_finite()).collect();
        if !numbers.is_empty() {
            return Some(Value::Number(tidy(compute(&numbers))));
        }
        if name != "Range" {
            return Some(Value::Null);
        }
    }
    if !matches!(name, "Earliest" | "Latest" | "Range") {
        return None;
    }

    let mut dates = values.iter().filter_map(|value| if let Value::Date(date) = value { Some(*date) } else { None });
    let Some(first) = dates.next() else { return Some(Value::Null) };
    let (mut earliest, mut latest): (Date, Date) = (first, first);
    for date in dates {
        if date.at < earliest.at {
            earliest = date;
        }
        if date.at > latest.at {
            latest = date;
        }
    }
    Some(match name {
        "Earliest" => Value::Date(earliest),
        "Latest" => Value::Date(latest),
        _ => Value::Duration(date_minus_date(latest, earliest, zone)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_fifteen_digits_as_the_app_does() {
        for (value, kept) in [
            (0.1 + 0.2, 0.3),
            (1.005, 1.005),
            (123_456_789_012_345.5, 123_456_789_012_346.0),
            (123_456_789_012_344.5, 123_456_789_012_345.0),
            (-123_456_789_012_344.5, -123_456_789_012_345.0),
            (9_007_199_254_740_992.0, 9_007_199_254_740_990.0),
            (5e-324, 5e-324),
            (f64::MAX, f64::INFINITY),
            (f64::INFINITY, f64::INFINITY),
        ] {
            assert_eq!(tidy(value), kept, "{value}");
        }
        assert!(tidy(-0.0).is_sign_positive());
    }
}

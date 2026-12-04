//! A page as a mate reads it: the accessibility tree from
//! `Accessibility.getFullAXTree`, one line per element, each with a ref
//! (`e12`) that `act` turns back into the element.

use std::collections::HashMap;

use serde_json::Value;

/// Roles with nothing to say of their own; their children are shown in their place.
const SKIPPED: &[&str] = &[
    "generic",
    "none",
    "presentation",
    "InlineTextBox",
    "LineBreak",
    "Ignored",
];

/// The longest snapshot a mate gets, in characters.
const MAX_CHARS: usize = 40_000;

/// The text and the refs it hands out, ref to backend DOM node id.
pub struct Snapshot {
    pub text: String,
    pub refs: HashMap<String, i64>,
}

/// Renders the nodes of `Accessibility.getFullAXTree`.
pub fn render(nodes: &[Value]) -> Snapshot {
    let by_id: HashMap<&str, &Value> = nodes
        .iter()
        .filter_map(|n| Some((n.get("nodeId")?.as_str()?, n)))
        .collect();
    let mut out = Out {
        lines: Vec::new(),
        chars: 0,
        clipped: false,
        refs: HashMap::new(),
    };
    // The root is the node no other node lists as a child.
    let children: std::collections::HashSet<&str> =
        nodes.iter().flat_map(|n| ids(n, "childIds")).collect();
    if let Some(root) = nodes.iter().find(|n| {
        n.get("nodeId")
            .and_then(Value::as_str)
            .is_some_and(|id| !children.contains(id))
    }) {
        walk(root, &by_id, 0, "", &mut out);
    }
    let mut text = out.lines.join("\n");
    if out.clipped {
        text.push_str("\n… (the page goes on; scroll or use evaluate to read the rest)");
    }
    Snapshot {
        text,
        refs: out.refs,
    }
}

struct Out {
    lines: Vec<String>,
    chars: usize,
    clipped: bool,
    refs: HashMap<String, i64>,
}

fn ids<'a>(n: &'a Value, key: &str) -> impl Iterator<Item = &'a str> {
    n.get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

fn field<'a>(n: &'a Value, key: &str) -> Option<&'a Value> {
    n.get(key)?.get("value")
}

fn text_of(v: Option<&Value>) -> String {
    let s = match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    };
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > 200 {
        format!("{}…", s.chars().take(200).collect::<String>())
    } else {
        s
    }
}

fn walk(n: &Value, by_id: &HashMap<&str, &Value>, depth: usize, parent_name: &str, out: &mut Out) {
    if out.clipped {
        return;
    }
    let role = field(n, "role").and_then(Value::as_str).unwrap_or("");
    let name = text_of(field(n, "name"));
    let ignored = n.get("ignored").and_then(Value::as_bool).unwrap_or(false);
    let shown = !ignored
        && !SKIPPED.contains(&role)
        && !(role == "StaticText" && (name.is_empty() || name == parent_name));

    let (child_depth, child_parent) = if shown {
        let mut line = format!("{}- ", "  ".repeat(depth));
        if role == "StaticText" {
            line.push_str(&format!("text {name:?}"));
        } else {
            line.push_str(role);
            if !name.is_empty() {
                line.push_str(&format!(" {name:?}"));
            }
            if let Some(backend) = n.get("backendDOMNodeId").and_then(Value::as_i64) {
                let r = format!("e{}", out.refs.len() + 1);
                line.push_str(&format!(" [ref={r}]"));
                out.refs.insert(r, backend);
            }
            let value = text_of(field(n, "value"));
            if !value.is_empty() {
                line.push_str(&format!(" value={value:?}"));
            }
            line.push_str(&states(n));
        }
        out.chars += line.len() + 1;
        if out.chars > MAX_CHARS {
            out.clipped = true;
            return;
        }
        out.lines.push(line);
        (depth + 1, name.as_str())
    } else {
        (depth, parent_name)
    };
    let child_parent = child_parent.to_owned();
    for id in ids(n, "childIds") {
        if let Some(c) = by_id.get(id) {
            walk(c, by_id, child_depth, &child_parent, out);
        }
    }
}

/// The states worth a mate's notice: ` checked disabled level=2`.
fn states(n: &Value) -> String {
    let mut s = String::new();
    for p in n
        .get("properties")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let name = p.get("name").and_then(Value::as_str).unwrap_or("");
        let v = field(p, "value");
        match (name, v) {
            ("checked" | "pressed", Some(Value::String(t))) if t == "true" || t == "mixed" => s
                .push_str(&format!(
                    " {name}{}",
                    if t == "mixed" { "=mixed" } else { "" }
                )),
            (
                "checked" | "pressed" | "disabled" | "expanded" | "selected" | "required"
                | "focused",
                Some(Value::Bool(true)),
            ) => s.push_str(&format!(" {name}")),
            ("expanded", Some(Value::Bool(false))) => s.push_str(" collapsed"),
            ("level", Some(l)) => s.push_str(&format!(" level={l}")),
            _ => {}
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn node(id: &str, role: &str, name: &str, children: &[&str], backend: Option<i64>) -> Value {
        let mut n = json!({
            "nodeId": id, "ignored": false,
            "role": {"type": "role", "value": role},
            "name": {"type": "computedString", "value": name},
            "childIds": children,
        });
        if let Some(b) = backend {
            n["backendDOMNodeId"] = b.into();
        }
        n
    }

    #[test]
    fn a_page_reads_as_an_outline_with_refs_and_no_wrappers() {
        let mut check = node("6", "checkbox", "Remember me", &[], Some(60));
        check["properties"] =
            json!([{"name": "checked", "value": {"type": "tristate", "value": "true"}}]);
        let mut field = node("4", "textbox", "Email", &[], Some(40));
        field["value"] = json!({"type": "string", "value": "a@b.c"});
        let nodes = vec![
            node("1", "RootWebArea", "Sign in", &["2"], Some(1)),
            node("2", "generic", "", &["3", "4", "5", "6", "8"], Some(2)),
            node("3", "heading", "Welcome   back", &["7"], Some(30)),
            field,
            node("5", "button", "Log in", &["9"], Some(50)),
            check,
            node("7", "StaticText", "Welcome back", &[], None),
            node("8", "StaticText", "Forgot it?", &[], None),
            node("9", "StaticText", "Log in", &[], None),
        ];
        let s = render(&nodes);
        assert_eq!(
            s.text,
            [
                r#"- RootWebArea "Sign in" [ref=e1]"#,
                r#"  - heading "Welcome back" [ref=e2]"#,
                r#"  - textbox "Email" [ref=e3] value="a@b.c""#,
                r#"  - button "Log in" [ref=e4]"#,
                r#"  - checkbox "Remember me" [ref=e5] checked"#,
                r#"  - text "Forgot it?""#,
            ]
            .join("\n")
        );
        assert_eq!(s.refs["e4"], 50);
        assert_eq!(s.refs.len(), 5);
    }

    #[test]
    fn a_huge_page_is_clipped_with_a_note() {
        let ids: Vec<String> = (2..5000).map(|i| i.to_string()).collect();
        let mut nodes = vec![node(
            "1",
            "RootWebArea",
            "",
            &ids.iter().map(String::as_str).collect::<Vec<_>>(),
            None,
        )];
        for id in &ids {
            nodes.push(node(
                id,
                "link",
                "a fairly long link name to fill the page",
                &[],
                Some(7),
            ));
        }
        let s = render(&nodes);
        assert!(s.text.len() <= MAX_CHARS + 100);
        assert!(s.text.ends_with("use evaluate to read the rest)"));
    }
}

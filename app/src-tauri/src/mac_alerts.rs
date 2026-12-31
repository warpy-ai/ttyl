//! Notifications on macOS, with one listener for every click.
//!
//! The notification plugin follows clicks by parking a thread per
//! notification and asking the system, twice a second on the main thread,
//! whether it is still there. Alerts nobody clears add up: at 76 of them the
//! app spent all its time asking. Here the system calls one delegate when
//! something is clicked, so a waiting notification costs nothing.
//!
//! The system has room for one delegate and the plugin installs its own when
//! it sends, so a process that listens here must send here too.

// The replacement, UserNotifications, asks for permission in its own way and
// would put Setup's question to everyone again. The plugin uses this API too.
#![allow(deprecated)]

use std::cell::RefCell;

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{class, define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{
    ns_string, NSDictionary, NSString, NSUserNotification, NSUserNotificationActivationType,
    NSUserNotificationCenter, NSUserNotificationCenterDelegate,
};

/// Gets the mate the clicked notification was about.
type OnClick = Box<dyn Fn(Option<String>)>;

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the class has no
    // Drop of its own.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "TtylAlertClicks"]
    #[ivars = OnClick]
    struct Clicks;

    unsafe impl NSObjectProtocol for Clicks {}

    unsafe impl NSUserNotificationCenterDelegate for Clicks {
        #[unsafe(method(userNotificationCenter:didActivateNotification:))]
        fn activated(&self, center: &NSUserNotificationCenter, n: &NSUserNotification) {
            if n.activationType() == NSUserNotificationActivationType::ContentsClicked {
                (self.ivars())(mate_of(n));
            }
            center.removeDeliveredNotification(n);
        }
    }
);

thread_local! {
    /// The system doesn't keep its delegate alive, so we do.
    static CLICKS: RefCell<Option<Retained<Clicks>>> = const { RefCell::new(None) };
}

/// None outside an app bundle, which the bindings don't account for.
fn center() -> Option<Retained<NSUserNotificationCenter>> {
    // SAFETY: a class method without arguments that returns an object or nil.
    unsafe {
        msg_send![
            class!(NSUserNotificationCenter),
            defaultUserNotificationCenter
        ]
    }
}

/// Calls `on_click`, on the main thread, for every notification clicked from
/// now on. Returns false when this process can't have notifications.
pub fn listen(mtm: MainThreadMarker, on_click: impl Fn(Option<String>) + 'static) -> bool {
    let Some(center) = center() else {
        return false;
    };
    let clicks = Clicks::alloc(mtm).set_ivars(Box::new(on_click) as OnClick);
    // SAFETY: NSObject's plain initializer.
    let clicks: Retained<Clicks> = unsafe { msg_send![super(clicks), init] };
    // SAFETY: CLICKS keeps the delegate alive for as long as it is set.
    unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&*clicks))) };
    CLICKS.set(Some(clicks));
    true
}

/// Shows a notification. Returns false when this process can't.
pub fn post(title: &str, body: &str, sound: Option<&str>, mate_id: Option<&str>) -> bool {
    autoreleasepool(|_| {
        let Some(center) = center() else {
            return false;
        };
        center.deliverNotification(&build(title, body, sound, mate_id));
        true
    })
}

fn build(
    title: &str,
    body: &str,
    sound: Option<&str>,
    mate_id: Option<&str>,
) -> Retained<NSUserNotification> {
    let n = NSUserNotification::new();
    n.setTitle(Some(&NSString::from_str(title)));
    n.setInformativeText(Some(&NSString::from_str(body)));
    n.setHasActionButton(false);
    if let Some(sound) = sound {
        n.setSoundName(Some(&NSString::from_str(sound)));
    }
    if let Some(id) = mate_id {
        let id = NSString::from_str(id);
        let id: &AnyObject = &id;
        let info = NSDictionary::from_slices(&[ns_string!("mate_id")], &[id]);
        // SAFETY: a string, which is a property list, as userInfo must be.
        unsafe { n.setUserInfo(Some(&info)) };
    }
    n
}

fn mate_of(n: &NSUserNotification) -> Option<String> {
    let id = n.userInfo()?.objectForKey(ns_string!("mate_id"))?;
    Some(id.downcast_ref::<NSString>()?.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notification_carries_its_mate() {
        let n = build("Pip", "Done", Some("Pop"), Some("mate-1"));
        assert_eq!(mate_of(&n).as_deref(), Some("mate-1"));
        assert_eq!(n.title().unwrap().to_string(), "Pip");
        assert_eq!(n.informativeText().unwrap().to_string(), "Done");
        assert_eq!(n.soundName().unwrap().to_string(), "Pop");
    }

    #[test]
    fn a_notification_without_a_mate_or_sound_has_neither() {
        let n = build("ttyl", "Hello", None, None);
        assert_eq!(mate_of(&n), None);
        assert!(n.soundName().is_none());
    }
}

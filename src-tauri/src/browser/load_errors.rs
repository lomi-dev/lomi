//! Wry's WKNavigationDelegate reports only committed and finished loads. A
//! load that fails before commit (no server, unknown host) reports nothing,
//! so the pane kept its Stop button and showed no message. WebView2 and
//! WebKitGTK finish such loads with their own error page.
use objc2::{
    ffi::class_replaceMethod,
    rc::Weak,
    runtime::{AnyObject, Imp, Sel},
    sel,
};
use objc2_foundation::{ns_string, NSError, NSURL};
use objc2_web_kit::WKWebView;
use std::{cell::RefCell, sync::Once};
use tauri::Manager;

thread_local! {
    // Registration and delegate callbacks both run on the AppKit thread.
    static PANES: RefCell<Vec<(Weak<WKWebView>, tauri::AppHandle, String)>> =
        const { RefCell::new(Vec::new()) };
}

/// A stopped or replaced load (NSURLErrorCancelled) and WebKit's own policy
/// cancels, such as a download, are not failures to show.
fn reportable(domain: &str, code: isize) -> bool {
    domain == "NSURLErrorDomain" && code != -999
}

/// Names the address that failed. The page URL is only a fallback, because it
/// can still hold the page shown before the failed load.
fn message(failing_url: Option<&str>, page_url: &str, reason: &str) -> String {
    let url = failing_url
        .filter(|url| !url.is_empty())
        .unwrap_or(page_url);
    format!("Could not open {url}: {reason}")
}

unsafe extern "C" fn failed(
    _delegate: *mut AnyObject,
    _selector: Sel,
    view: &WKWebView,
    _navigation: *mut AnyObject,
    error: &NSError,
) {
    if !reportable(&error.domain().to_string(), error.code()) {
        return;
    }
    let pane = PANES.with_borrow(|panes| {
        panes
            .iter()
            .find(|(weak, ..)| weak.load().is_some_and(|v| std::ptr::eq(&*v, view)))
            .map(|(_, app, id)| (app.clone(), id.clone()))
    });
    let Some((app, id)) = pane else {
        return;
    };
    let failing_url = error
        .userInfo()
        .objectForKey(ns_string!("NSErrorFailingURLKey"))
        .and_then(|value| value.downcast::<NSURL>().ok())
        .and_then(|url| url.absoluteString())
        .map(|url| url.to_string());
    let reason = error.localizedDescription().to_string();
    super::update(&app, &id, |page| {
        page.loading = false;
        page.error = message(failing_url.as_deref(), &page.url, &reason);
    });
}

/// Adds both failure handlers to the class behind the view's navigation
/// delegate (shared by all Wry views, so once) and maps this view to its pane.
pub fn install(view: &tauri::Webview, id: String) -> Result<(), String> {
    let app = view.app_handle().clone();
    view.with_webview(move |platform| {
        static ONCE: Once = Once::new();
        let native = unsafe { &*platform.inner().cast::<WKWebView>() };
        let Some(delegate) = (unsafe { native.navigationDelegate() }) else {
            return;
        };
        let object: &AnyObject = delegate.as_ref();
        let class = object.class();
        ONCE.call_once(|| unsafe {
            type Handler =
                unsafe extern "C" fn(*mut AnyObject, Sel, &WKWebView, *mut AnyObject, &NSError);
            let handler: Handler = failed;
            for selector in [
                sel!(webView:didFailProvisionalNavigation:withError:),
                sel!(webView:didFailNavigation:withError:),
            ] {
                class_replaceMethod(
                    class as *const _ as *mut _,
                    selector,
                    std::mem::transmute::<Handler, Imp>(handler),
                    c"v@:@@@".as_ptr(),
                );
            }
        });
        // WebKit reads which handlers a delegate has when it is set, so the
        // view that came before the class change would not see them.
        unsafe { native.setNavigationDelegate(Some(&delegate)) };
        PANES.with_borrow_mut(|panes| {
            panes.retain(|(weak, _, pane)| *pane != id && weak.load().is_some());
            panes.push((Weak::new(native), app, id));
        });
    })
    .map_err(|_| "Cannot install browser load error reporting.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::{message, reportable};

    #[test]
    fn only_real_load_failures_are_reported() {
        assert!(reportable("NSURLErrorDomain", -1004)); // cannot connect to host
        assert!(reportable("NSURLErrorDomain", -1003)); // host not found
        assert!(!reportable("NSURLErrorDomain", -999)); // stopped or replaced
        assert!(!reportable("WebKitErrorDomain", 102)); // policy cancel, download
    }

    #[test]
    fn the_message_names_the_address_that_failed() {
        let reason = "Could not connect to the server.";
        assert_eq!(
            message(
                Some("http://localhost:3000/"),
                "https://old.example/",
                reason
            ),
            "Could not open http://localhost:3000/: Could not connect to the server."
        );
        assert_eq!(
            message(None, "https://old.example/", reason),
            "Could not open https://old.example/: Could not connect to the server."
        );
        assert_eq!(
            message(Some(""), "https://old.example/", reason),
            "Could not open https://old.example/: Could not connect to the server."
        );
    }
}

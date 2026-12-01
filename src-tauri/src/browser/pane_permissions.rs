//! Wry's WKUIDelegate grants every media-capture request. Ordinary panes
//! deny it instead, so a page cannot reach the microphone Lomi may already
//! hold TCC consent for. Audit 2026-12: D1-1.
use objc2::{
    ffi::class_replaceMethod,
    runtime::{AnyObject, Imp},
    sel,
};
use objc2_web_kit::{WKFrameInfo, WKPermissionDecision, WKSecurityOrigin, WKWebView};
use std::sync::Once;

unsafe extern "C" fn deny_media(
    _delegate: *mut AnyObject,
    _selector: objc2::runtime::Sel,
    _view: *mut AnyObject,
    _origin: &WKSecurityOrigin,
    _frame: &WKFrameInfo,
    _kind: isize,
    completion: &block2::Block<dyn Fn(WKPermissionDecision)>,
) {
    completion.call((WKPermissionDecision::Deny,));
}

/// Replaces the media-capture handler on the class behind the view's UI
/// delegate. The class is shared by all Wry views, so this runs once.
pub fn install(view: &tauri::Webview) -> Result<(), String> {
    view.with_webview(|platform| {
        static ONCE: Once = Once::new();
        let native = unsafe { &*platform.inner().cast::<WKWebView>() };
        let Some(delegate) = (unsafe { native.UIDelegate() }) else {
            return;
        };
        let object: &AnyObject = delegate.as_ref();
        let class = object.class();
        ONCE.call_once(|| unsafe {
            type Handler = unsafe extern "C" fn(
                *mut AnyObject,
                objc2::runtime::Sel,
                *mut AnyObject,
                &WKSecurityOrigin,
                &WKFrameInfo,
                isize,
                &block2::Block<dyn Fn(WKPermissionDecision)>,
            );
            let handler: Handler = deny_media;
            class_replaceMethod(
                class as *const _ as *mut _,
                sel!(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:),
                std::mem::transmute::<Handler, Imp>(handler),
                c"v@:@@@q@?".as_ptr(),
            );
        });
    })
    .map_err(|_| "Cannot install browser permission policy.".to_owned())
}

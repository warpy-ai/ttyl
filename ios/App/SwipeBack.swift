import UIKit

// The screens hide the navigation bar to draw their own header, and UIKit
// turns off the edge swipe back along with it. This turns it back on:
// swiping in from the left edge goes back, as anywhere else on iOS.
extension UINavigationController: @retroactive UIGestureRecognizerDelegate {
    override open func viewDidLoad() {
        super.viewDidLoad()
        interactivePopGestureRecognizer?.delegate = self
    }

    /// Only with somewhere to go back to: on the root it would wedge the stack.
    public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        viewControllers.count > 1
    }
}

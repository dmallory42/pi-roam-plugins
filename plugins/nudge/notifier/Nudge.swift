// Shows a macOS notification for Pi and, when it is clicked, says which chat it was about and brings Pi forward.
//   post <id> <title> <body> <workspace> <click file> [seen]
//   remove <id>
// Without arguments macOS started it for a click.
import AppKit
import UserNotifications

let pi = "com.earendil.pi-roam"

final class Nudge: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
	let center = UNUserNotificationCenter.current()
	let args = Array(CommandLine.arguments.dropFirst())

	func applicationWillFinishLaunching(_: Notification) {
		center.delegate = self
	}

	func applicationDidFinishLaunching(_: Notification) {
		switch args.first {
		case "post" where args.count >= 6: post()
		case "remove" where args.count >= 2:
			center.removeDeliveredNotifications(withIdentifiers: [args[1]])
			quit(after: 0.5)
		default: quit(after: 10)
		}
	}

	func post() {
		if args.count > 6, args[6] == "seen", watching() { return quit(after: 0) }
		center.requestAuthorization(options: [.alert, .sound]) { allowed, error in
			guard allowed else {
				FileHandle.standardError.write(Data("not allowed: \(error?.localizedDescription ?? "off in System Settings")\n".utf8))
				return self.quit(after: 0, code: 2)
			}
			let content = UNMutableNotificationContent()
			content.title = self.args[2]
			content.body = self.args[3]
			content.sound = .default
			content.threadIdentifier = self.args[4]
			content.userInfo = ["workspace": self.args[4], "file": self.args[5]]
			self.center.add(UNNotificationRequest(identifier: self.args[1], content: content, trigger: nil)) { error in
				self.quit(after: 0.5, code: error == nil ? 0 : 3)
			}
		}
	}

	/// Pi is in front and someone used the Mac in the last minute.
	func watching() -> Bool {
		let any = CGEventType(rawValue: ~0)!
		return NSWorkspace.shared.frontmostApplication?.bundleIdentifier == pi
			&& CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any) < 60
	}

	func userNotificationCenter(
		_: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
		withCompletionHandler done: @escaping () -> Void
	) {
		let info = response.notification.request.content.userInfo
		if let workspace = info["workspace"] as? String, let file = info["file"] as? String {
			try? Data(workspace.utf8).write(to: URL(fileURLWithPath: file), options: .atomic)
		}
		done()
		guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: pi) else { return quit(after: 0) }
		NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration()) { _, _ in
			self.quit(after: 0)
		}
	}

	func userNotificationCenter(
		_: UNUserNotificationCenter, willPresent _: UNNotification,
		withCompletionHandler show: @escaping (UNNotificationPresentationOptions) -> Void
	) {
		show([.banner, .list, .sound])
	}

	func quit(after seconds: Double, code: Int32 = 0) {
		DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { exit(code) }
	}
}

let app = NSApplication.shared
let nudge = Nudge()
app.delegate = nudge
app.setActivationPolicy(.accessory)
app.run()

const fs = require("fs");
const path = require("path");
const {
  IOSConfig,
  withAppDelegate,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

// Built with the iOS 27 SDK, an app that has not adopted the UIScene lifecycle
// is killed at launch (_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption):
// the splash screen flashes and the app is gone. The AppDelegate Expo SDK 54
// generates still builds its own UIWindow in didFinishLaunching. This moves
// that window into a SceneDelegate and declares the scene in Info.plist.
//
// With a scene, UIKit stops calling the AppDelegate for URLs and app state, so
// the SceneDelegate hands them back to it: the komfy://setup pairing link
// (cold start through launchOptions, warm through open url) and the lifecycle
// callbacks Expo's AppDelegate subscribers listen to.
const SCENE_DELEGATE = `import React
import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  private var appDelegate: AppDelegate? {
    UIApplication.shared.delegate as? AppDelegate
  }

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = appDelegate,
          let factory = appDelegate.reactNativeFactory else { return }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.window = window

    // Read back by Linking.getInitialURL() when the app is opened by a link.
    var launchOptions: [UIApplication.LaunchOptionsKey: Any] = [:]
    if let url = connectionOptions.urlContexts.first?.url {
      launchOptions[.url] = url
    }

    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard let context = URLContexts.first else { return }
    var options: [UIApplication.OpenURLOptionsKey: Any] = [
      .openInPlace: context.options.openInPlace
    ]
    if let source = context.options.sourceApplication {
      options[.sourceApplication] = source
    }
    _ = appDelegate?.application(UIApplication.shared, open: context.url, options: options)
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = appDelegate?.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    appDelegate?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    appDelegate?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    appDelegate?.applicationWillEnterForeground(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    appDelegate?.applicationDidEnterBackground(UIApplication.shared)
  }
}
`;

// The window block of the generated didFinishLaunching. The SceneDelegate now
// owns the window; the factory stays created here, before any scene connects.
const WINDOW_BLOCK =
  /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n[\s\S]*?#endif\n/;

function withSceneDelegateFile(config) {
  return withDangerousMod(config, [
    "ios",
    async (config) => {
      const { platformProjectRoot, projectName } = config.modRequest;
      fs.writeFileSync(path.join(platformProjectRoot, projectName, "SceneDelegate.swift"), SCENE_DELEGATE);
      return config;
    },
  ]);
}

function withSceneDelegateInProject(config) {
  return withXcodeProject(config, (config) => {
    const { projectName } = config.modRequest;
    const filepath = `${projectName}/SceneDelegate.swift`;
    if (!config.modResults.hasFile(filepath)) {
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: projectName,
        project: config.modResults,
      });
    }
    return config;
  });
}

function withSceneManifest(config) {
  return withInfoPlist(config, (config) => {
    config.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
          },
        ],
      },
    };
    return config;
  });
}

function withoutAppDelegateWindow(config) {
  return withAppDelegate(config, (config) => {
    const contents = config.modResults.contents;
    if (contents.includes("window is created by SceneDelegate")) return config;
    if (!WINDOW_BLOCK.test(contents)) {
      throw new Error("withSceneLifecycle: the AppDelegate window block was not found; check the generated AppDelegate.swift");
    }
    config.modResults.contents = contents.replace(
      WINDOW_BLOCK,
      "\n    // The window is created by SceneDelegate (plugins/withSceneLifecycle.js).\n",
    );
    return config;
  });
}

module.exports = function withSceneLifecycle(config) {
  config = withoutAppDelegateWindow(config);
  config = withSceneManifest(config);
  config = withSceneDelegateInProject(config);
  config = withSceneDelegateFile(config);
  return config;
};

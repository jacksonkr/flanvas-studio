# Putting a Flanvas animation into an app

How to take an animation made in Flanvas Studio into a web page or a mobile app. Written for
people and for AI assistants doing the work (the Flanvas MCP server gives Claude this guide as
the `integration_guide` tool).

## 1. Choose the format

| The animation | Export | Plays with |
| --- | --- | --- |
| Shapes, symbols, tweens, masks, images: anything that plays by itself (loaders, onboarding, empty states, icons, celebrations, mascots) | **Lottie** (`export_media` format `lottie`, or File › Export Lottie, GIF, video or images › Lottie) | lottie-ios, lottie-android, lottie-react-native, Flutter `lottie`, lottie-web: native vector rendering |
| Needs frame scripts, buttons, text fields or filters | **HTML for apps** (`export_html` kind `app`, or File › Export for apps) | `FlanvasView` ([flanvas-ios](https://github.com/jacksonkr/flanvas-ios), [flanvas-android](https://github.com/jacksonkr/flanvas-android)) or an iframe: a web view running the Flanvas player |
| A video, a GIF for a README, frames for a game engine | `export_media` `mp4` / `webm` / `gif` / `sprite-sheet` | anything |

Prefer Lottie for apps. The Lottie export reports what it left out (scripts, filters, SWF text);
if something important is on that list, either redraw it without that feature or use HTML for apps.

App logic that frame scripts would do in Flash (wait for a tap, jump to a section, stop at the
end) moves into the app: put **frame labels** on the keyframes where sections start. They become
Lottie **markers**, and the app plays sections by name. If the movie should play once, a
`stop()` at the end becomes "loop off" in the app (the export says so).

Name the elements you want to change from code (`"name": "badge"`): the name becomes the
Lottie layer name, which keypaths use (see dynamic colors below).

## 2. Put the file in the project

Write the export straight into the project (the MCP tools take a `path` relative to the folder
Claude was started in):

| Project | Put the .json in | Name |
| --- | --- | --- |
| iOS (Xcode) | the app's resources folder, e.g. `MyApp/Animations/rocket.json` | any |
| Android | `app/src/main/res/raw/` | lowercase letters, digits and `_` only: `rocket_launch.json` |
| Web (Vite, Next, CRA, plain) | `public/animations/` (served as is) | any |
| React Native | `assets/animations/` | any |
| Flutter | `assets/animations/`, listed under `flutter: assets:` in `pubspec.yaml` | any |

iOS: in projects whose folders are Xcode "synchronized" groups (the default since Xcode 16) a
file in the folder is included automatically. In older projects add the file to the app
target (Copy Bundle Resources); without that, `.named("rocket")` finds nothing at runtime.

iOS projects generated from a spec (XcodeGen's `project.yml`, Tuist's `Project.swift`): make
the changes in the spec, not in the `.xcodeproj`, which is rebuilt from it. Add the Lottie
package there (XcodeGen: `packages: Lottie: url: https://github.com/airbnb/lottie-spm.git`,
`from: 4.5.0`, and `- package: Lottie` under the target's `dependencies`), put the .json in a
folder the target's `sources` already cover, then run `xcodegen generate` (or `tuist generate`)
before building. Ask the user to run it if you can't.

## 3. Play it

### iOS (Swift)

Add the package `https://github.com/airbnb/lottie-spm.git` (Lottie 4.x).

SwiftUI:

```swift
import Lottie

LottieView(animation: .named("rocket"))
    .playing(loopMode: .loop)
    .resizable()
    .aspectRatio(contentMode: .fit)

// a section, by marker (frame label), once
LottieView(animation: .named("rocket"))
    .playbackMode(.playing(.marker("liftoff", loopMode: .playOnce)))
```

UIKit:

```swift
let view = LottieAnimationView(name: "rocket")
view.contentMode = .scaleAspectFit
view.loopMode = .loop
view.play()
view.play(marker: "liftoff", loopMode: .playOnce)            // one section
view.play(fromMarker: "countdown", toMarker: "liftoff")      // from one label to the next
```

### Android (Kotlin)

Add `implementation("com.airbnb.android:lottie-compose:6.6.0")` (Compose) or
`implementation("com.airbnb.android:lottie:6.6.0")` (Views).

Compose:

```kotlin
val composition by rememberLottieComposition(LottieCompositionSpec.RawRes(R.raw.rocket_launch))
LottieAnimation(composition, iterations = LottieConstants.IterateForever)

// a section, by marker
LottieAnimation(composition, clipSpec = LottieClipSpec.Marker("liftoff"), iterations = 1)
```

Views:

```xml
<com.airbnb.lottie.LottieAnimationView
    android:id="@+id/rocket"
    android:layout_width="match_parent" android:layout_height="200dp"
    app:lottie_rawRes="@raw/rocket_launch" app:lottie_autoPlay="true" app:lottie_loop="true" />
```

```kotlin
binding.rocket.setMinAndMaxFrame("liftoff")   // one section, by marker
binding.rocket.playAnimation()
```

### Web

```html
<div id="rocket" style="width: 320px; aspect-ratio: 550 / 400"></div>
<script src="https://cdn.jsdelivr.net/npm/lottie-web@5/build/player/lottie_light.min.js"></script>
<script>
  const anim = lottie.loadAnimation({
    container: document.getElementById('rocket'), renderer: 'svg',
    loop: true, autoplay: true, path: '/animations/rocket.json'
  });
  // anim.goToAndPlay('liftoff', true)   // a marker
</script>
```

With a bundler: `npm i lottie-web`, then `import lottie from 'lottie-web/build/player/lottie_light'`.
In React, call `loadAnimation` in a `useEffect` on a ref and `destroy()` it in the cleanup.

### React Native

`npm i lottie-react-native` (then `cd ios && pod install`):

```tsx
import LottieView from 'lottie-react-native';

<LottieView source={require('./assets/animations/rocket.json')} autoPlay loop style={{ width: 320, aspectRatio: 550 / 400 }} />
```

For one section, take the marker's frames from the export (it lists them) and call
`ref.current?.play(startFrame, endFrame)`.

### Flutter

`flutter pub add lottie`:

```dart
Lottie.asset('assets/animations/rocket.json', repeat: true, fit: BoxFit.contain)
```

For a section, give it an `AnimationController` and use the composition's marker:
`final m = composition.getMarker('liftoff'); controller.animateTo(m!.end, from: m.start)`
(marker start and end are 0–1 progress).

## 4. Change it from code

- **Speed, direction, progress:** every player has them (`animationSpeed`, `speed`,
  `currentProgress` / `progress`).
- **Colors at runtime** (brand colors, dark mode), by keypath: layer name (the element's name
  in Studio), then the shape group, then the property. `**` matches anything.
  - iOS: `view.setValueProvider(ColorValueProvider(LottieColor(r: 1, g: 0.4, b: 0, a: 1)), keypath: AnimationKeypath(keypath: "badge.**.Color"))`
  - Android: `view.addValueCallback(KeyPath("badge", "**"), LottieProperty.COLOR) { Color.RED }`
- **Taps:** Lottie doesn't handle input. Put the view in a button or gesture handler and play a
  marker in response.

## 5. Check it

- Open the export in Studio's export dialog (it plays it with lottie-web, which renders like
  the native players) or drop the file on https://lottiefiles.com/preview.
- Build and run the app once; a missing resource fails silently on iOS (`.named` returns nil)
  and with an exception on Android.
- Keep the Studio document (`save_document`): later changes are made there and exported again
  over the same file.

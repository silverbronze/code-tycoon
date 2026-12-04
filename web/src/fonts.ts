// The two typefaces, served from here instead of Google Fonts: no third-party request holding up
// the first paint (a slow line on a phone waited on it), and they work offline and through the relay.
// Each file only loads for the characters a page actually uses (unicode-range).
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';

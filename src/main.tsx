import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import { ThemeProvider } from "next-themes";
import App from "./App.tsx";
import "./index.css";
import "./lib/i18n"; // Initialise i18next before anything renders
import { migrateStorageKeys, KEYS } from "./lib/workshopLocalStorage";

// Migrate legacy localStorage keys to the `sp:` namespace before rendering.
migrateStorageKeys();

// Registered after the window `load` event (`immediate: false`): installing
// the service worker downloads the whole precache, which must not compete
// with the page's own first-load requests.
registerSW({ immediate: false });

const rootElement = document.getElementById("root")!;
createRoot(rootElement).render(
	<ThemeProvider
		attribute="class"
		defaultTheme="system"
		enableSystem
		storageKey={KEYS.theme}
		disableTransitionOnChange
	>
		<App />
	</ThemeProvider>,
);

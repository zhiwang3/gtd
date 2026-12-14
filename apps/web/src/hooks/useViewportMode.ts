import { useEffect, useState } from "react";
import { MOBILE_MEDIA_QUERY, type ViewportMode } from "../platform/layout-config.js";

function readViewportMode(): ViewportMode {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
		return "desktop";
	}
	return window.matchMedia(MOBILE_MEDIA_QUERY).matches ? "mobile" : "desktop";
}

export function useViewportMode(): ViewportMode {
	const [mode, setMode] = useState<ViewportMode>(readViewportMode);

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
			return;
		}
		const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
		const update = (): void => {
			setMode(mql.matches ? "mobile" : "desktop");
		};
		update();
		mql.addEventListener("change", update);
		return () => mql.removeEventListener("change", update);
	}, []);

	return mode;
}

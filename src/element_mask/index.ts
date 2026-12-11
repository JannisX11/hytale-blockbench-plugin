//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { setupElementPicking } from "./picking";
import { setupMaskState } from "./state";
import { setupMaskXray } from "./xray";

/** Paint mode: select elements and their texture area with the Selection tool, and paint the selection with x-ray */
export function setupElementMask() {
	setupMaskState();
	setupElementPicking();
	setupMaskXray();
}

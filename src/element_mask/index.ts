//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { setupElementPicking } from "./picking";
import { setupMaskState } from "./state";

/** Paint mode: select elements and their texture area with the Selection tool */
export function setupElementMask() {
	setupMaskState();
	setupElementPicking();
}

import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";

/**
 * Blockbench's UV editor drag refreshes the UVs of every element in the project after each
 * mouse move, though only the dragged elements change. Narrow that refresh to the dragged ones.
 */
export function setupUVDragView() {
	type DragOptions = { onDrag?: (...args: unknown[]) => unknown };
	let vue = UVEditor.vue;
	let originalDrag = vue.drag;
	let originalUpdateView = Canvas.updateView;
	// Set right after onDrag, so the next updateView is the drag's own refresh
	let refreshPending = false;

	vue.drag = function (this: unknown, options: DragOptions) {
		let onDrag = options.onDrag;
		if (onDrag && isHytaleFormat()) {
			options.onDrag = function (this: unknown, ...args: unknown[]) {
				let result = onDrag.apply(this, args);
				refreshPending = true;
				return result;
			};
		}
		return originalDrag.call(this, options);
	};

	let updateView = function (this: typeof Canvas, options: UpdateViewOptions) {
		if (refreshPending) {
			refreshPending = false;
			let aspects = options.element_aspects;
			let uvOnly = aspects && Object.keys(aspects).length == 1 && aspects.uv;
			if (uvOnly && options.elements === Outliner.elements) {
				options = { ...options, elements: UVEditor.getMappableElements() };
			}
		}
		return originalUpdateView.call(this, options);
	};
	Object.assign(Canvas, { updateView });

	track({
		delete() {
			vue.drag = originalDrag;
			Object.assign(Canvas, { updateView: originalUpdateView });
		}
	});
}

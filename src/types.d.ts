
declare module "*.png" {
	const value: string;
	export default value;
}
declare module "*.json" {
	const val: any;
	export default val;
}
// Blockbench's listener helpers, read from window so a call can swap them
interface Window {
	addEventListeners: typeof addEventListeners;
	removeEventListeners: typeof removeEventListeners;
}

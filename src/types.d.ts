
declare module "*.png" {
	const value: string;
	export default value;
}
declare module "*.json" {
	const val: any;
	export default val;
}

interface BarItemRegistry {
	move_texture_with_uv: Toggle
}


 // Renderer-independent weather simulation can be shared; Three.js render passes cannot.
export { WeatherSim, START_T, sunAt } from "../../weather/WeatherSim.js";
export { clamp } from "../../weather/psychro.js";
export const WEATHER_RENDERER_STATUS = "Babylon weather visuals pending";

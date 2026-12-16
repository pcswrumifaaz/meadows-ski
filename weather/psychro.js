// Humidity physics (pure). Temperatures in deg C, pressure in hPa, vapor pressure e in hPa. RH is 0..1 over liquid water, as stations report it.
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Saturation vapor pressure over water (Alduchov & Eskridge 1996, Magnus form). */
export const es = Tc => 6.1094 * Math.exp(17.625 * Tc / (Tc + 243.04));
export const dewPoint = (Tc, rh) => { const g = Math.log(Math.max(rh, 1e-4)) + 17.625 * Tc / (243.04 + Tc); return 243.04 * g / (17.625 - g); };
export const relHumidity = (Tc, Td) => Math.min(1, es(Td) / es(Tc));
/** Water-vapor density (g/m3) from vapor pressure e (hPa) and temperature. */
export const vaporDensity = (Tc, e) => 216.7 * e / (Tc + 273.15);
/** Mixing ratio (g/kg of dry air). */
export const mixingRatio = (e, p) => 622 * e / (p - e);
/** Wet-bulb temperature (Stull 2011), valid roughly for RH 5..99%, T -20..50. Decides rain vs snow. */
export function wetBulb(Tc, rh) {
  const R = clamp(rh * 100, 5, 99.5);
  return Math.min(Tc, Tc * Math.atan(0.151977 * Math.sqrt(R + 8.313659)) + Math.atan(Tc + R) - Math.atan(R - 1.676331) + 0.00391838 * Math.pow(R, 1.5) * Math.atan(0.023101 * R) - 4.686035);
}
/** Station pressure (hPa) at altitude z (m) from sea-level pressure, standard atmosphere. */
export const stationPressure = (pmsl, z) => pmsl * Math.pow(1 - 0.0065 * z / 288.15, 5.255);
/** Approximate lifting condensation level above the surface (m): 125 m per degree of dew-point depression. */
export const lclAbove = (Tc, Td) => 125 * Math.max(0, Tc - Td);
/** Snow-to-liquid ratio: wet snow near 0 C is dense, cold snow is light. */
export const snowToLiquid = Tc => clamp(8 - Tc, 6, 25);
/** Liquid water content (g/m3) of fog that forms when air holding dew point Td is cooled to T (below Td): the vapor that no longer fits. */
export const fogLWC = (Tc, Tdu) => Tdu > Tc ? Math.max(0, vaporDensity(Tdu, es(Tdu)) - vaporDensity(Tc, es(Tc))) : 0;
/** Visible extinction (1/m) of cloud/fog from liquid water content (g/m3), effective droplet radius ~8 microns. */
export const cloudExtinction = lwc => 0.1875 * lwc;
/** Extinction (1/m) from snowfall rate S (mm/h liquid equivalent); about 1 km visibility at 1 mm/h. */
export const snowExtinction = S => S > 0 ? 0.0035 * Math.pow(S, 0.9) : 0;

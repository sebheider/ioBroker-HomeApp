/** Datapoints of a local weather station that can be mapped in the settings (key = server WEATHER_STATE_KEYS, label = catalog key). */
export const WEATHER_FIELDS = [
  { key: 'temperature', label: 'common.outdoorTemperature', unit: '°C' },
  { key: 'feelsLike', label: 'weather.feelsLikeTemperatureWindChill', unit: '°C' },
  { key: 'dewPoint', label: 'weather.dewPoint', unit: '°C' },
  { key: 'humidity', label: 'common.humidity', unit: '%' },
  { key: 'pressure', label: 'common.airPressure', unit: 'hPa' },
  { key: 'windSpeed', label: 'weather.windSpeedAverage', unit: 'km/h' },
  { key: 'windGust', label: 'weather.windGustsPeak', unit: 'km/h' },
  { key: 'windDir', label: 'weather.windDirectionDegrees', unit: '°' },
  { key: 'rainToday', label: 'weather.rainToday', unit: 'mm' },
  { key: 'rainLastHour', label: 'weather.rainLastHour', unit: 'mm' },
  { key: 'lux', label: 'common.brightness', unit: 'lx' },
] as const;

/** Key of a mappable weather station datapoint. */
export type WeatherFieldKey = (typeof WEATHER_FIELDS)[number]['key'];

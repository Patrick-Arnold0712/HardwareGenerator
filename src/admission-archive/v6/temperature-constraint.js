'use strict';

const TEMPERATURE_UNSUPPORTED = '当前模板不支持测温、温度阈值或温控联动，无法生成该需求。请修改需求；不会用普通电路替代。';
function temperatureRequirementBlock(rawText) {
  const text = String(rawText || '').normalize('NFKC');
  return /温度|温控|测温|恒温|热敏|过温|过热|摄氏|℃|°\s*[CF]|\btemp(?:erature)?\b|\d+(?:\.\d+)?\s*度\s*(?:及?以上|以下|时|才)|thermostat|thermistor|\b(?:BME280|BMP280|DS18B20|DHT11|DHT22|TMP36|NTC|PT1000?)\b/i.test(text)
    ? TEMPERATURE_UNSUPPORTED : null;
}

module.exports = { temperatureRequirementBlock };

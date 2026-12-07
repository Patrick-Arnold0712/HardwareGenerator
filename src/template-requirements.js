'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const ruleFiles = ['template-requirements.js', 'temperature-constraint.js'];
const rulesSHA256 = createHash('sha256').update(JSON.stringify(ruleFiles.map(name => [name, fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r\n/g, '\n')]))).digest('hex');
const { temperatureRequirementBlock } = require('./temperature-constraint.js');
const LED = /(?<![a-z])led(?![a-z])|指示灯|发光二极管/i;
const VOLTAGE = String.raw`(?<![\d.])(\d+(?:\.\d+)?)\s*(mv|毫伏|v(?:dc)?|伏)(?![a-z])`;

const QTY = String.raw`(?<![\d.])(\d+(?:\.\d+)?)\s*(mv|毫伏|v(?:dc)?|伏)?(?![\d.a-z])`;
const BOUND = new RegExp(QTY + String.raw`\s*(–|—|~|-|至|到|to\b|或者|或|or\b|/)\s*` +
  String.raw`(\d+(?:\.\d+)?)\s*(mv|毫伏|v(?:dc)?|伏)(?![a-z])`, 'gi');
const TOLERANCE = new RegExp(QTY + String.raw`\s*±\s*(\d+(?:\.\d+)?)\s*(%|mv|毫伏|v(?:dc)?|伏)(?![a-z])`, 'gi');
const MILLIVOLTS = /^(?:mv|毫伏)$/i;
function toMillivolts(value, unit) {
  const result = Number(value) * (MILLIVOLTS.test(unit) ? 1 : 1000);
  return Number.isFinite(result) ? result : null;
}
function supplyEnvelopeIssue(text) {
  const message = '固定 5V 指示灯板只提供标称 5V 的工程预览，不能承诺你要求的供电范围、公差或多种电压。本次不生成替代工程。';
  const inSupplyClause = (start, end) => {
    const prefix = text.slice(0, start);
    const suffix = text.slice(end);
    return /(?:供电(?:电压|范围)?|电源电压|电源输入|输入电压|supply(?:\s+voltage)?)\s*(?:(?:是|为|[:=]|可选|at|of)\s*)*$/i.test(prefix) ||
      /^\s*(?:直流)?\s*(?:供电|电源|power\s+supply)/i.test(suffix);
  };
  for (const m of text.matchAll(BOUND)) {
    if (!inSupplyClause(m.index, m.index + m[0].length)) continue;
    const a = toMillivolts(m[1], m[2] || m[5]);
    const b = toMillivolts(m[4], m[5]);
    if (a === 5000 && b === 5000) continue;
    const alternatives = /^(?:或|或者|or|\/)$/i.test(m[3]);
    const requested = alternatives ? {kind:'alternatives', millivolts:[a,b]} :
      {kind:'range', endpointsMillivolts:[a,b]};
    return {id:'led-supply-envelope', unit:'V', message, requested};
  }
  for (const m of text.matchAll(TOLERANCE)) {
    if (!inSupplyClause(m.index, m.index + m[0].length) || (!m[2] && m[4] === '%')) continue;
    const nominal = toMillivolts(m[1], m[2] || m[4]);
    if (nominal === 5000 && Number(m[3]) === 0) continue;
    const percent = m[4] === '%';
    const value = percent ? Number(m[3]) : toMillivolts(m[3], m[4]);
    return {id:'led-supply-envelope', unit:'V', message,
      requested:{kind:'tolerance', nominalMillivolts:nominal, tolerance:{value:Number.isFinite(value) ? value : null, unit:percent ? '%' : 'mV'}}};
  }
  return null;
}

function rcExternalImpedanceIssue(text) {
  // Only explicit source/load resistance or connection claims, not a bare part value.
  const impedance=String.raw`(?<![\d.])(\d+(?:\.\d+)?\s*(?:[kmg]\s*)?(?:ω|欧姆|欧|ohms?))(?![a-z])`;
  const loadEnd=String.raw`\s*(?:的\s*)?(?:阻性\s*|电阻性\s*)?(?:负载|负荷)`;
  const outputConnector=String.raw`输出\s*(?:端(?:子)?|口)?\s*(?:(?:需要|必须|须|要)\s*)?(?:外接|连接(?:到)?|挂接|接(?:到|入)?|驱动|带)\s*`;
  const patterns=[
    ['load','(?:'+outputConnector+impedance+loadEnd+String.raw`|(?:负载(?:阻抗|电阻)?|负荷(?:阻抗|电阻)?|load\s+(?:impedance|resistance))\s*(?:为|是|of|[:=])?\s*`+impedance+')'],
    ['source',String.raw`(?:信号源(?:阻抗|内阻|电阻)|输出源阻抗|source\s+(?:impedance|resistance))\s*(?:为|是|of|[:=])?\s*`+impedance]
  ];
  const declined=/(?:不(?:要|是|用|需要|考虑|接)?|无需|无须|not|no)\s*$/i;
  for(const [role,pattern] of patterns){
    for(const m of text.matchAll(new RegExp(pattern,'gi'))){
      if(declined.test(text.slice(0,m.index))) continue;
      return {id:'rc-external-impedance',unit:'Ω',
        message:'固定 RC 预览没有针对指定负载或信号源阻抗进行设计和验证。本次不生成替代工程。',
        requested:{role,ohmsText:m[1]||m[2]}};
    }
  }
  return null;
}

function templateRequirementIssue(rawText, templateId) {
  const thermal = temperatureRequirementBlock(rawText);
  if (thermal) return { id: 'temperature-control', message: thermal };
  const text = String(rawText || '').normalize('NFKC');
  const usbC = String.raw`(?:usb[\s-]*c|type[\s-]*c)`;
  const onboardPort = [
    new RegExp(String.raw`(?:板载|板上(?:加|装|要|需要|有)?|自带|内置)\s*(?:一个)?\s*` + usbC, 'i'),
    new RegExp(String.raw`(?:必须有|需要|要有|加一个|装一个)\s*` + usbC + String.raw`\s*(?:供电|下载|数据)?\s*(?:接口|插座|母座|连接器)`, 'i')
  ];
  const negatedPort = /(?:不(?:需要|想要|用|要|带|装|加|设|留|做|配|要求)?|无(?:需)?|免装)\s*(?:在\s*)?$/;
  const requiresPort = onboardPort.some(pattern => {
    const matches = text.matchAll(new RegExp(pattern.source, pattern.flags + 'g'));
    return [...matches].some(match => !negatedPort.test(text.slice(0, match.index)));
  });
  if (requiresPort) {
    return {id:'onboard-usbc-interface',message:'固定模板没有板载 USB-C 接口，不能用测试点代替你要求的接口。'};
  }
  const rcContext = templateId === 'rc-low-pass-filter' || /\brc\b|低通|滤波|low[\s-]*pass|\bfilter\b/i.test(text);
  if (rcContext) {
    // The fixed schematic has one resistor/capacitor stage, not a configurable order.
    const orders = [
      /(?<![\d.])([0-9]+|[一二两三四五六七八九十]+)\s*阶(?!段)/g,
      /\b([0-9]+|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:st|nd|rd|th)?[\s-]+order\b/gi
    ];
    const declined = /(?:不(?:需要|要|用|考虑|做)|无须|无需|not|no)\s*$/i;
    for (const pattern of orders) {
      for (const match of text.matchAll(pattern)) {
        const order = match[1].toLowerCase();
        if (declined.test(text.slice(0, match.index)) ||
            order === '一' || order === 'first' || Number(order) === 1) continue;
        return {id:'rc-filter-order',message:'固定 RC 模板只有一阶，不能代替你指定的其他阶数。本次不生成替代电路。'};
      }
    }
  }
  // Fixed template is an engineering preview. Its nominal R/C values do not
  // prove requested cutoff under a real source/load and tolerance envelope.
  const freq = String.raw`(?<![\d.])\d+(?:\.\d+)?\s*(?:[kmg]?hz|[千兆吉]?赫兹)`;
  const cutoffLabel = String.raw`(?:截止(?:频率|点)?|拐点频率|\bcut[\s-]*off(?:\s+frequency)?\b|\bf[\s_]?c\b)`;
  const cutoffPatterns = [
    new RegExp(cutoffLabel + String.raw`\s*(?:(?:应|要|设为|等于|约|为|在|是|低于|高于|不超过|至少|between|below|above|at|of|around|[:=<>≤≥~±])\s*)*` + freq,'i'),
    new RegExp(freq + String.raw`\s*(?:的|at)?\s*(?:` + cutoffLabel + String.raw`|低通(?:滤波)?|low[\s-]*pass)`,'i')
  ];
  if (rcContext && cutoffPatterns.some(re => re.test(text))) {
    return {id:'rc-cutoff-target',unit:'Hz',message:'固定 RC 模板只能出示例图，不能承诺你指定的截止频率。需要另按目标频率、信号源和负载设计并验证；本次不生成替代工程。'};
  }
  const externalImpedance=rcContext && rcExternalImpedanceIssue(text);
  if (externalImpedance) return externalImpedance;
  if (templateId !== '5v-led-indicator' && !LED.test(text)) return null;
  const envelope = supplyEnvelopeIssue(text);
  if (envelope) return envelope;

  // Only treat a voltage as a supply when the words say so, or when the
  // voltage directly modifies the LED board. A forward drop is not a supply.
  const rules = [
    new RegExp(String.raw`(?:供电(?:电压)?|电源电压|电源输入|supply(?:\s+voltage)?)\s*(?:是|为|[:=]|at|of)?\s*` + VOLTAGE, 'gi'),
    new RegExp(VOLTAGE + String.raw`\s*(?:直流)?\s*(?:供电|电源|power\s+supply)`, 'gi'),
    new RegExp(VOLTAGE + String.raw`\s*(?:的)?\s*(?:(?<![a-z])led(?![a-z])|指示灯|发光二极管)`, 'gi')
  ];
  for (const re of rules) {
    for (const m of text.matchAll(re)) {
      const millivolts = ['mv','毫伏'].includes(m[2].toLowerCase());
      if (Number(m[1]) !== (millivolts ? 5000 : 5)) {
        return { id: 'led-supply-voltage', unit: 'V', message: '这款 LED 指示灯板只支持 5V 供电。你填的供电电压不是 5V，不能用现有电路代替。' };
      }
    }
  }
  return null;
}
function requirementAdmission(input, templateId = null) {
  const text = String(input ?? '');
  const issue = templateRequirementIssue(text, templateId);
  const inputSHA256 = createHash('sha256').update(text, 'utf8').digest('hex');
  const subject = templateId || 'unselected-template';
  return {
    version: 'hg-fixed-template-admission/8',
    rulesSHA256,
    subject,
    inputSHA256,
    decision: issue ? 'REJECT' : 'NO_BLOCKING_RULE_MATCHED',
    engineeringStatus: 'UNKNOWN',
    constraints: issue ? [{
      constraint_id: issue.id,
      source: 'SUBMITTED_REQUIREMENT',
      subject,
      expression: 'REQUEST_NOT_SUPPORTED_BY_FIXED_TEMPLATES',
      unit: issue.unit || null,
      severity: 'BLOCKER',
      method: 'DETERMINISTIC_TEXT_ADMISSION',
      status: 'REJECT',
      evidence: { inputSHA256, message: issue.message,
        ...(issue.requested ? {requested:issue.requested} : {}),
        ...(issue.id==='led-supply-envelope' ? {previewNominalMillivolts:5000} : {}) }
    }] : []
  };
}
module.exports = { templateRequirementIssue, requirementAdmission };

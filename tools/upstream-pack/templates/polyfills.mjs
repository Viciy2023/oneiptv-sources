// 无 ICU 的 nodejs-mobile (Node 18) 环境兼容垫片：Intl.DateTimeFormat 与 TextDecoder
import { isUtf8 } from 'node:buffer';

const ZONE_OFFSET_MINUTES = {
  'Asia/Shanghai': 480,
  'Asia/Urumqi': 480,
  'Asia/Hong_Kong': 480,
  'Asia/Taipei': 480,
  'Asia/Tokyo': 540,
  UTC: 0,
  'Etc/UTC': 0,
  GMT: 0,
};

const pad2 = (v) => String(v).padStart(2, '0');

function createCompatDateTimeFormat() {
  return class CompatDateTimeFormat {
    constructor(locale = 'en-CA', options = {}) {
      this.locale = locale || 'en-CA';
      this.options = options || {};
    }

    formatToParts(date = new Date()) {
      const d = date instanceof Date ? date : new Date(date);
      const zone = this.options.timeZone;
      const offsetMinutes = Object.prototype.hasOwnProperty.call(ZONE_OFFSET_MINUTES, zone)
        ? ZONE_OFFSET_MINUTES[zone]
        : -d.getTimezoneOffset();
      const shifted = new Date(d.getTime() + offsetMinutes * 60_000);
      const y = String(shifted.getUTCFullYear());
      const m = pad2(shifted.getUTCMonth() + 1);
      const day = pad2(shifted.getUTCDate());
      return [
        { type: 'year', value: y },
        { type: 'literal', value: '-' },
        { type: 'month', value: m },
        { type: 'literal', value: '-' },
        { type: 'day', value: day },
      ];
    }

    format(date = new Date()) {
      const parts = this.formatToParts(date);
      const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
      return `${map.year}-${map.month}-${map.day}`;
    }

    resolvedOptions() {
      return { locale: this.locale, timeZone: this.options.timeZone || 'UTC', ...this.options };
    }
  };
}

function toUint8Array(input) {
  if (input == null) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return new Uint8Array(0);
}

export function installPolyfills(globalObj = globalThis) {
  let installedIntl = false;
  let wrappedTextDecoder = false;

  if (!globalObj.Intl || typeof globalObj.Intl.DateTimeFormat !== 'function') {
    globalObj.Intl = { DateTimeFormat: createCompatDateTimeFormat() };
    installedIntl = true;
  }

  const NativeTD = globalObj.TextDecoder;
  if (typeof NativeTD === 'function') {
    let fatalOk = false;
    try {
      const td = new NativeTD('utf-8', { fatal: true });
      td.decode(new Uint8Array([0xff]));
      fatalOk = false;
    } catch (e) {
      fatalOk = !!e && (e instanceof TypeError || e.name === 'TypeError');
    }

    let gbkSupported = true;
    try { new NativeTD('gbk'); } catch { gbkSupported = false; }

    if (!fatalOk || !gbkSupported) {
      const isUtf8Fn = typeof isUtf8 === 'function' ? isUtf8 : null;
      class CompatTextDecoder {
        constructor(label = 'utf-8', options = {}) {
          const opts = { ...options };
          const wantFatal = opts.fatal === true;
          const normalized = String(label).toLowerCase().replace('_', '-');

          if ((normalized === 'gbk' || normalized === 'gb18030' || normalized === 'big5') && !gbkSupported) {
            label = 'utf-8';
          }
          if (wantFatal && !fatalOk) {
            // 不依赖底层 fatal，由本包装层校验（仅对 utf-8 路径做严格字节检查）
            delete opts.fatal;
          }
          this.bigEndian = normalized === 'utf-16be' || normalized === 'utf16be';
          if (this.bigEndian) label = 'utf-16le';
          this.strictUtf8 = wantFatal && (normalized === 'utf-8' || normalized === 'utf8');
          this.inner = new NativeTD(label, opts);
          this.encoding = this.inner.encoding || String(label);
        }

        decode(input) {
          let bytes = toUint8Array(input);
          if (this.bigEndian) {
            const swapped = new Uint8Array(bytes.length);
            for (let i = 0; i + 1 < bytes.length; i += 2) {
              swapped[i] = bytes[i + 1];
              swapped[i + 1] = bytes[i];
            }
            bytes = swapped;
          }
          if (this.strictUtf8) {
            if (isUtf8Fn && !isUtf8Fn(bytes)) {
              throw new TypeError('The encoded data was not valid for encoding utf-8');
            }
          }
          return this.inner.decode(bytes);
        }
      }
      globalObj.TextDecoder = CompatTextDecoder;
      wrappedTextDecoder = true;
    }
  }

  return { installedIntl, wrappedTextDecoder };
}

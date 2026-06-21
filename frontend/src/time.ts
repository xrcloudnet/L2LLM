export const CLIENT_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function inferMarketTimeZone(symbolOrMarket?: string, marketType?: string) {
  const value = String(symbolOrMarket || "").trim().toUpperCase();
  const type = String(marketType || "").trim().toLowerCase();
  if (type === "cn" || /^(SH|SZ)?\d{6}$/.test(value) || /^\d{6}\.(SH|SZ)$/.test(value)) return "Asia/Shanghai";
  if (type === "hk" || /^\d{4,5}\.HK$/.test(value) || /^HK\.\d{4,5}$/.test(value)) return "Asia/Hong_Kong";
  return "America/New_York";
}

function zonedWallTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string
) {
  const desired = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = desired;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });

  for (let i = 0; i < 3; i += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(utc)).map((part) => [part.type, part.value]));
    const actual = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second)
    );
    utc += desired - actual;
  }
  return utc;
}

export function parseMarketTime(value: unknown, timeZone: string) {
  if (value == null || value === "") return Date.now();
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric > 100000000000 ? numeric : numeric * 1000;

  const text = String(value).trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : Date.now();
  }

  const match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (match) {
    return zonedWallTimeToUtcMs(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4] || 0),
      Number(match[5] || 0),
      Number(match[6] || 0),
      timeZone
    );
  }

  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export function formatMarketTime(value: number, timeZone: string) {
  return new Intl.DateTimeFormat([], {
    timeZone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(new Date(value));
}

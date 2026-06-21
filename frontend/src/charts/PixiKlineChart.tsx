import { Application, Container, Graphics, Text } from "pixi.js";
import { useEffect, useMemo, useRef } from "react";
import { formatMarketTime, inferMarketTimeZone, parseMarketTime } from "../time";
import type { Candle, MarketPayload, RealtimeTick } from "../types";

interface Props {
  market: MarketPayload | null;
  latestTick: RealtimeTick | null;
}

interface NormalizedCandle {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Viewport {
  start: number;
  count: number;
}

interface Crosshair {
  x: number;
  y: number;
}

interface Layers {
  root: Container;
  crosshair: Graphics;
  tooltip: Text;
}

const MIN_BARS = 30;
const MAX_BARS = 360;
const DEFAULT_BARS = 180;

function toMs(value: Candle["time"], timeZone: string) {
  return parseMarketTime(value, timeZone);
}

function normalizeCandles(candles: Candle[], timeZone: string) {
  return candles
    .map((candle) => ({
      timeMs: toMs(candle.time, timeZone),
      open: Number(candle.open),
      high: Number(candle.high),
      low: Number(candle.low),
      close: Number(candle.close),
      volume: Number(candle.volume || 0)
    }))
    .filter((candle) => [candle.timeMs, candle.open, candle.high, candle.low, candle.close].every(Number.isFinite))
    .sort((a, b) => a.timeMs - b.timeMs);
}

function candleColor(candle: Pick<NormalizedCandle, "open" | "close">) {
  return candle.close >= candle.open ? 0xef5350 : 0x22c55e;
}

function formatDate(value: number, timeZone: string) {
  return formatMarketTime(value, timeZone);
}

function fmt(value: number, digits = 2) {
  return Number.isFinite(value) ? value.toFixed(digits) : "--";
}

function movingAverage(candles: NormalizedCandle[], size: number) {
  const values = new Array<number | null>(candles.length).fill(null);
  let sum = 0;
  candles.forEach((candle, index) => {
    sum += candle.close;
    if (index >= size) sum -= candles[index - size].close;
    if (index >= size - 1) values[index] = sum / size;
  });
  return values;
}

function ema(values: number[], period: number) {
  const result = new Array<number>(values.length).fill(0);
  const k = 2 / (period + 1);
  values.forEach((value, index) => {
    result[index] = index === 0 ? value : value * k + result[index - 1] * (1 - k);
  });
  return result;
}

function macd(candles: NormalizedCandle[]) {
  const closes = candles.map((item) => item.close);
  const dif = ema(closes, 12).map((value, index) => value - ema(closes, 26)[index]);
  const dea = ema(dif, 9);
  return dif.map((value, index) => ({
    dif: value,
    dea: dea[index],
    bar: (value - dea[index]) * 2
  }));
}

function clampViewport(viewport: Viewport, total: number): Viewport {
  const count = Math.max(MIN_BARS, Math.min(MAX_BARS, viewport.count, Math.max(total, MIN_BARS)));
  const start = Math.max(0, Math.min(total - count, viewport.start));
  return { start, count };
}

function latestViewport(total: number): Viewport {
  const count = Math.min(DEFAULT_BARS, Math.max(total, MIN_BARS));
  return { start: Math.max(0, total - count), count };
}

function viewportAtRight(viewport: Viewport, total: number) {
  if (!total) return true;
  const clamped = clampViewport(viewport, total);
  return clamped.start + clamped.count >= total - 1;
}

function followLatestViewport(viewport: Viewport, total: number): Viewport {
  const count = Math.min(viewport.count || DEFAULT_BARS, Math.max(total, MIN_BARS), MAX_BARS);
  return clampViewport({ start: Math.max(0, total - count), count }, total);
}

export function PixiKlineChart({ market, latestTick }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const layersRef = useRef<Layers | null>(null);
  const viewportRef = useRef<Viewport>({ start: 0, count: DEFAULT_BARS });
  const crosshairRef = useRef<Crosshair | null>(null);
  const draggingRef = useRef<{ x: number; start: number } | null>(null);
  const candlesRef = useRef<NormalizedCandle[]>([]);
  const previousTotalRef = useRef(0);
  const livePriceRef = useRef<number | undefined>(undefined);
  const timeZoneRef = useRef("America/New_York");

  const marketTimeZone = inferMarketTimeZone(market?.symbol, market?.marketType);
  const candles = useMemo(() => normalizeCandles(market?.candles || [], marketTimeZone), [market, marketTimeZone]);

  const render = () => {
    const app = appRef.current;
    const layers = layersRef.current;
    if (!app || !layers) return;
    drawChart(app, layers, candlesRef.current, livePriceRef.current, viewportRef.current, crosshairRef.current, timeZoneRef.current);
  };

  useEffect(() => {
    let disposed = false;
    const host = hostRef.current;
    if (!host) return;
    const target: HTMLElement = host;

    async function setup() {
      const app = new Application();
      await app.init({ background: "#10171b", antialias: true, resizeTo: target });
      if (disposed) {
        app.destroy(true);
        return;
      }

      target.appendChild(app.canvas);
      appRef.current = app;
      const root = new Container();
      const crosshair = new Graphics();
      const tooltip = new Text({ text: "", style: { fill: "#e5eef0", fontSize: 12 } });
      app.stage.addChild(root, crosshair, tooltip);
      layersRef.current = { root, crosshair, tooltip };

      const canvas = app.canvas;
      canvas.addEventListener("wheel", onWheel, { passive: false });
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointerleave", onPointerLeave);
      render();
    }

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const all = candlesRef.current;
      if (!all.length) return;
      const current = clampViewport(viewportRef.current, all.length);
      const direction = event.deltaY > 0 ? 1 : -1;
      const nextCount = Math.round(current.count * (direction > 0 ? 1.16 : 0.86));
      const hostRect = hostRef.current?.getBoundingClientRect();
      const ratio = hostRect ? Math.max(0, Math.min(1, (event.clientX - hostRect.left - 54) / Math.max(1, hostRect.width - 126))) : 0.5;
      const anchor = current.start + Math.floor(current.count * ratio);
      const nextStart = anchor - Math.floor(nextCount * ratio);
      viewportRef.current = clampViewport({ start: nextStart, count: nextCount }, all.length);
      render();
    };

    const onPointerDown = (event: PointerEvent) => {
      draggingRef.current = { x: event.clientX, start: viewportRef.current.start };
    };

    const onPointerMove = (event: PointerEvent) => {
      const rect = hostRef.current?.getBoundingClientRect();
      if (!rect) return;
      const all = candlesRef.current;
      const viewport = clampViewport(viewportRef.current, all.length);
      const plotW = Math.max(1, rect.width - 126);

      if (draggingRef.current && all.length) {
        const dx = event.clientX - draggingRef.current.x;
        const bars = Math.round((-dx / plotW) * viewport.count);
        viewportRef.current = clampViewport({ start: draggingRef.current.start + bars, count: viewport.count }, all.length);
      }

      crosshairRef.current = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top
      };
      render();
    };

    const onPointerUp = () => {
      draggingRef.current = null;
    };

    const onPointerLeave = () => {
      crosshairRef.current = null;
      draggingRef.current = null;
      render();
    };

    setup();
    return () => {
      disposed = true;
      const canvas = appRef.current?.canvas;
      canvas?.removeEventListener("wheel", onWheel);
      canvas?.removeEventListener("pointerdown", onPointerDown);
      canvas?.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvas?.removeEventListener("pointerleave", onPointerLeave);
      appRef.current?.destroy(true, { children: true });
      appRef.current = null;
      layersRef.current = null;
      target.replaceChildren();
    };
  }, []);

  useEffect(() => {
    const previousTotal = previousTotalRef.current;
    const wasFollowingLatest = previousTotal === 0 || viewportAtRight(viewportRef.current, previousTotal);
    candlesRef.current = candles;
    previousTotalRef.current = candles.length;
    livePriceRef.current = latestTick?.price ?? market?.quote?.price;
    timeZoneRef.current = marketTimeZone;
    viewportRef.current = wasFollowingLatest
      ? followLatestViewport(viewportRef.current.start === 0 ? latestViewport(candles.length) : viewportRef.current, candles.length)
      : clampViewport(viewportRef.current, candles.length);
    render();
  }, [candles, latestTick?.price, market?.quote?.price]);

  return <div className="pixi-chart" ref={hostRef} />;
}

function drawChart(
  app: Application,
  layers: Layers,
  candles: NormalizedCandle[],
  livePrice: number | undefined,
  viewport: Viewport,
  crosshair: Crosshair | null,
  timeZone: string
) {
  layers.root.removeChildren();
  layers.crosshair.clear();
  layers.tooltip.text = "";

  const width = app.renderer.width;
  const height = app.renderer.height;
  const pad = { left: 54, right: 72, top: 18, bottom: 28 };
  const macdH = Math.max(82, height * 0.18);
  const volumeH = Math.max(72, height * 0.16);
  const priceH = height - pad.top - pad.bottom - volumeH - macdH - 24;
  const priceTop = pad.top;
  const volumeTop = priceTop + priceH + 10;
  const macdTop = volumeTop + volumeH + 14;
  const plotW = width - pad.left - pad.right;
  const graphics = new Graphics();
  layers.root.addChild(graphics);

  graphics.rect(0, 0, width, height).fill(0x10171b);
  if (!candles.length || plotW <= 20 || priceH <= 60) {
    layers.root.addChild(new Text({ text: "No candle data", x: 24, y: 24, style: { fill: "#95a3a4", fontSize: 13 } }));
    return;
  }

  const clamped = clampViewport(viewport, candles.length);
  viewport.start = clamped.start;
  viewport.count = clamped.count;
  const view = candles.slice(clamped.start, clamped.start + clamped.count);
  const slot = plotW / view.length;
  const body = Math.max(2, Math.min(11, slot * 0.58));
  const live = Number(livePrice);
  const highs = view.map((item) => item.high);
  const lows = view.map((item) => item.low);
  if (Number.isFinite(live)) {
    highs.push(live);
    lows.push(live);
  }
  const max = Math.max(...highs);
  const min = Math.min(...lows);
  const span = Math.max(max - min, Math.abs(max) * 0.002, 0.01);
  const yPrice = (price: number) => priceTop + ((max - price) / span) * priceH;

  drawPriceGrid(layers.root, graphics, width, pad, priceTop, priceH, min, max);
  drawCandles(graphics, view, pad.left, slot, body, yPrice);
  drawMovingAverage(graphics, view, movingAverage(view, 5), pad.left, slot, yPrice, 0xf0c95a);
  drawMovingAverage(graphics, view, movingAverage(view, 20), pad.left, slot, yPrice, 0x4fb3d9);
  drawVolume(graphics, view, pad.left, volumeTop, volumeH, plotW, slot, body);
  drawMacd(graphics, view, pad.left, macdTop, macdH, plotW, slot);
  drawAxisLabels(layers.root, view, pad.left, slot, height, timeZone);

  if (Number.isFinite(live)) {
    const y = yPrice(live);
    graphics.moveTo(pad.left, y).lineTo(width - pad.right, y).stroke({ color: 0xe5eef0, width: 1, alpha: 0.8 });
    layers.root.addChild(new Text({ text: live.toFixed(3), x: width - pad.right + 8, y: y - 8, style: { fill: "#e5eef0", fontSize: 12 } }));
  }

  if (crosshair) {
    drawCrosshair(layers, view, crosshair, pad.left, plotW, slot, priceTop, priceH, volumeTop, volumeH, macdTop, macdH, min, max, timeZone);
  }
}

function drawPriceGrid(root: Container, graphics: Graphics, width: number, pad: { left: number; right: number }, top: number, h: number, min: number, max: number) {
  const span = max - min;
  for (let i = 0; i <= 4; i += 1) {
    const y = top + (h / 4) * i;
    const price = max - (span / 4) * i;
    graphics.moveTo(pad.left, y).lineTo(width - pad.right, y).stroke({ color: 0x223039, width: 1 });
    root.addChild(new Text({ text: price.toFixed(2), x: 8, y: y - 8, style: { fill: "#95a3a4", fontSize: 11 } }));
  }
}

function drawCandles(graphics: Graphics, view: NormalizedCandle[], left: number, slot: number, body: number, yPrice: (price: number) => number) {
  view.forEach((candle, index) => {
    const x = left + index * slot + slot / 2;
    const color = candleColor(candle);
    graphics.moveTo(x, yPrice(candle.high)).lineTo(x, yPrice(candle.low)).stroke({ color, width: 1 });
    const top = yPrice(Math.max(candle.open, candle.close));
    const bottom = yPrice(Math.min(candle.open, candle.close));
    graphics.rect(x - body / 2, top, body, Math.max(1.5, bottom - top)).fill(color);
  });
}

function drawMovingAverage(graphics: Graphics, view: NormalizedCandle[], values: Array<number | null>, left: number, slot: number, yPrice: (price: number) => number, color: number) {
  let started = false;
  values.forEach((value, index) => {
    if (value == null) return;
    const x = left + index * slot + slot / 2;
    const y = yPrice(value);
    if (!started) {
      graphics.moveTo(x, y);
      started = true;
    } else {
      graphics.lineTo(x, y);
    }
  });
  if (started) graphics.stroke({ color, width: 1.4 });
}

function drawVolume(graphics: Graphics, view: NormalizedCandle[], left: number, top: number, h: number, plotW: number, slot: number, body: number) {
  graphics.rect(left, top, plotW, h).stroke({ color: 0x223039, width: 1 });
  const maxVolume = Math.max(...view.map((item) => item.volume), 1);
  view.forEach((candle, index) => {
    const barH = (candle.volume / maxVolume) * (h - 8);
    const x = left + index * slot + slot / 2;
    graphics.rect(x - body / 2, top + h - barH, body, Math.max(1, barH)).fill({ color: candleColor(candle), alpha: 0.45 });
  });
}

function drawMacd(graphics: Graphics, view: NormalizedCandle[], left: number, top: number, h: number, plotW: number, slot: number) {
  graphics.rect(left, top, plotW, h).stroke({ color: 0x223039, width: 1 });
  const values = macd(view);
  const maxAbs = Math.max(...values.flatMap((item) => [Math.abs(item.dif), Math.abs(item.dea), Math.abs(item.bar)]), 0.01);
  const mid = top + h / 2;
  const y = (value: number) => mid - (value / maxAbs) * (h * 0.42);
  graphics.moveTo(left, mid).lineTo(left + plotW, mid).stroke({ color: 0x2b3d46, width: 1 });
  values.forEach((item, index) => {
    const x = left + index * slot + slot / 2;
    const yy = y(item.bar);
    graphics.rect(x - Math.max(1, slot * 0.22), Math.min(mid, yy), Math.max(1, slot * 0.44), Math.max(1, Math.abs(mid - yy))).fill(item.bar >= 0 ? 0xef5350 : 0x22c55e);
  });
  drawLineValues(graphics, values.map((item) => item.dif), left, slot, y, 0xf0c95a);
  drawLineValues(graphics, values.map((item) => item.dea), left, slot, y, 0x4fb3d9);
}

function drawLineValues(graphics: Graphics, values: number[], left: number, slot: number, y: (value: number) => number, color: number) {
  values.forEach((value, index) => {
    const x = left + index * slot + slot / 2;
    if (index === 0) graphics.moveTo(x, y(value));
    else graphics.lineTo(x, y(value));
  });
  graphics.stroke({ color, width: 1.2 });
}

function drawAxisLabels(root: Container, view: NormalizedCandle[], left: number, slot: number, height: number, timeZone: string) {
  [0, Math.floor(view.length / 2), view.length - 1].forEach((index) => {
    const candle = view[index];
    if (!candle) return;
    const x = left + index * slot + slot / 2;
    root.addChild(new Text({ text: formatDate(candle.timeMs, timeZone), x: x - 38, y: height - 22, style: { fill: "#95a3a4", fontSize: 11 } }));
  });
}

function drawCrosshair(
  layers: Layers,
  view: NormalizedCandle[],
  crosshair: Crosshair,
  left: number,
  plotW: number,
  slot: number,
  priceTop: number,
  priceH: number,
  volumeTop: number,
  volumeH: number,
  macdTop: number,
  macdH: number,
  min: number,
  max: number,
  timeZone: string
) {
  if (crosshair.x < left || crosshair.x > left + plotW || crosshair.y < priceTop || crosshair.y > macdTop + macdH) return;
  const index = Math.max(0, Math.min(view.length - 1, Math.floor((crosshair.x - left) / slot)));
  const candle = view[index];
  const x = left + index * slot + slot / 2;
  const g = layers.crosshair;
  g.moveTo(x, priceTop).lineTo(x, macdTop + macdH).stroke({ color: 0xe5eef0, width: 1, alpha: 0.45 });
  g.moveTo(left, crosshair.y).lineTo(left + plotW, crosshair.y).stroke({ color: 0xe5eef0, width: 1, alpha: 0.35 });
  const price = max - ((crosshair.y - priceTop) / priceH) * (max - min);
  layers.tooltip.text = `${formatDate(candle.timeMs, timeZone)}  O:${fmt(candle.open)} H:${fmt(candle.high)} L:${fmt(candle.low)} C:${fmt(candle.close)}  Vol:${fmt(candle.volume, 0)}  Px:${fmt(price)}`;
  layers.tooltip.x = left + 8;
  layers.tooltip.y = Math.max(priceTop + 4, Math.min(crosshair.y + 10, volumeTop + volumeH - 18));
}

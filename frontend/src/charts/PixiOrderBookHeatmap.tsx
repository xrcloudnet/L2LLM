import { Application, Container, Graphics, Text } from "pixi.js";
import { useEffect, useRef } from "react";
import { levelVolume, normalizeBook } from "../microstructure";
import type { OrderBook } from "../types";

interface Props {
  orderBook?: OrderBook;
}

export function PixiOrderBookHeatmap({ orderBook }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const rootRef = useRef<Container | null>(null);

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
      const root = new Container();
      app.stage.addChild(root);
      appRef.current = app;
      rootRef.current = root;
      draw(app, root, orderBook);
    }

    setup();
    return () => {
      disposed = true;
      appRef.current?.destroy(true, { children: true });
      appRef.current = null;
      rootRef.current = null;
      target.replaceChildren();
    };
  }, []);

  useEffect(() => {
    const app = appRef.current;
    const root = rootRef.current;
    if (app && root) draw(app, root, orderBook);
  }, [orderBook]);

  return <div className="book-heatmap" ref={hostRef} />;
}

function draw(app: Application, root: Container, orderBook?: OrderBook) {
  root.removeChildren();
  const width = app.renderer.width;
  const height = app.renderer.height;
  const g = new Graphics();
  root.addChild(g);
  g.rect(0, 0, width, height).fill(0x10171b);

  const { bids, asks } = normalizeBook(orderBook);
  const rows = [...asks.slice(0, 8).reverse().map((item) => ({ ...item, side: "ask" })), ...bids.slice(0, 8).map((item) => ({ ...item, side: "bid" }))];
  const maxVolume = Math.max(...rows.map(levelVolume), 1);
  const rowH = height / Math.max(1, rows.length);
  rows.forEach((row, index) => {
    const volume = levelVolume(row);
    const ratio = volume / maxVolume;
    const y = index * rowH;
    const color = row.side === "bid" ? 0x22c55e : 0xef5350;
    g.rect(0, y + 1, width * ratio, rowH - 2).fill({ color, alpha: 0.22 + ratio * 0.5 });
    root.addChild(new Text({
      text: `${row.side === "bid" ? "B" : "A"} ${row.price.toFixed(3)}  ${volume.toLocaleString()}`,
      x: 8,
      y: y + 4,
      style: { fill: "#dce8ea", fontSize: 11 }
    }));
  });
}

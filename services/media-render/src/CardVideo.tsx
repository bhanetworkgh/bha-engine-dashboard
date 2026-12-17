import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";

export type CardProps = { kicker: string; headline: string; sub: string; foot: string };
export const defaultProps: CardProps = { kicker: "BHA vFarm", headline: "Placeholder headline", sub: "Placeholder sub line", foot: "bhanetwork.org/vfarm" };

const GOLD = "#e0b84a";

export const CardVideo: React.FC<CardProps> = ({ kicker, headline, sub, foot }) => {
  const f = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const tall = height > width;
  const pop = (d: number) => spring({ frame: f - d, fps, config: { damping: 200 } });
  const words = headline.split(/\s+/).filter(Boolean);
  const hSize = (tall ? 150 : 130) * (words.length > 8 ? 0.7 : 1);
  return (
    <AbsoluteFill style={{ background: "linear-gradient(160deg,#0a0a0a,#1b1f1a)", fontFamily: "Inter, system-ui, sans-serif", padding: 90, justifyContent: "center" }}>
      <div style={{ position: "absolute", left: 0, top: 0, height: 12, width: `${interpolate(f, [0, durationInFrames], [0, 100])}%`, background: GOLD }} />
      <div style={{ color: GOLD, fontSize: 38, letterSpacing: 4, textTransform: "uppercase", opacity: pop(0), transform: `translateY(${(1 - pop(0)) * 30}px)` }}>{kicker}</div>
      <div style={{ marginTop: 40, display: "flex", flexWrap: "wrap", columnGap: 26, rowGap: 6 }}>
        {words.map((w, i) => (
          <span key={i} style={{ color: "#fff", fontSize: hSize, fontWeight: 700, lineHeight: 1.05, opacity: pop(15 + i * 5), transform: `translateY(${(1 - pop(15 + i * 5)) * 60}px)` }}>{w}</span>
        ))}
      </div>
      <div style={{ marginTop: 60, color: "#d4d4d4", fontSize: tall ? 52 : 44, lineHeight: 1.35, opacity: pop(15 + words.length * 5 + 15) }}>{sub}</div>
      <div style={{ position: "absolute", bottom: tall ? 160 : 80, left: 90, right: 90, color: GOLD, fontSize: 40, opacity: pop(durationInFrames - 100) }}>{foot}</div>
    </AbsoluteFill>
  );
};

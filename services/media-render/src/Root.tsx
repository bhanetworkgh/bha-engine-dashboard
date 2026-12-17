import { Composition } from "remotion";
import { CardVideo, defaultProps } from "./CardVideo";

const FPS = 30;
const FRAMES = 240;

export const Root: React.FC = () => (
  <>
    <Composition id="Vertical" component={CardVideo} durationInFrames={FRAMES} fps={FPS} width={1080} height={1920} defaultProps={defaultProps} />
    <Composition id="Square" component={CardVideo} durationInFrames={FRAMES} fps={FPS} width={1080} height={1080} defaultProps={defaultProps} />
  </>
);

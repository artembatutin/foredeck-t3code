import { WRAPPED_START as START } from "@t3tools/client-runtime/state/wrapped";
import { FOREDECK_ANCHOR_BOX, FOREDECK_ANCHOR_CONTENT } from "@t3tools/shared/fd/branding";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

const { x, y, width: boxWidth, height: boxHeight } = FOREDECK_ANCHOR_BOX;
const VIEW_BOX = `${x} ${y} ${boxWidth} ${boxHeight}`;
const CONTENT = FOREDECK_ANCHOR_CONTENT.replaceAll("currentColor", START.accent);
const MARK_XML = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="${VIEW_BOX}">${CONTENT}</svg>`;
const REFLECTION_XML = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="${VIEW_BOX}"><defs><linearGradient id="depth" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.42"/><stop offset="0.72" stop-color="#fff" stop-opacity="0"/></linearGradient><mask id="fade"><rect x="${x}" y="${y}" width="${boxWidth}" height="${boxHeight}" fill="url(#depth)"/></mask></defs><g mask="url(#fade)"><g transform="matrix(1 0 0 -1 0 ${2 * y + boxHeight})">${CONTENT}</g></g></svg>`;

/** The anchor on its own reflection. */
export function AnchorReflection({ width }: { readonly width: number }) {
  const height = Math.round(Math.min(300, width * 0.74) * 0.6);
  const mark = Math.round((height * boxWidth) / boxHeight);
  const depth = Math.round(height * 0.86);
  return (
    <View>
      <View style={{ paddingHorizontal: 24 }}>
        <SvgXml xml={MARK_XML} width={mark} height={height} />
      </View>
      <View
        style={{
          borderTopWidth: 3,
          borderTopColor: START.accent,
          experimental_backgroundImage: `linear-gradient(${START.water}, ${START.bg} 85%)`,
          paddingHorizontal: 24,
          height: depth,
          overflow: "hidden",
        }}
      >
        <SvgXml xml={REFLECTION_XML} width={mark} height={height} />
      </View>
    </View>
  );
}

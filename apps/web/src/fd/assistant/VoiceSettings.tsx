import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { MicIcon, PlayIcon, SquareIcon } from "lucide-react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { selectLocalVoice } from "./speech";
import { useLocalVoices, useVoicePreferences } from "./voicePreferences";

export function VoiceSettings() {
  const gt = useGT();
  const [preferences, setPreferences] = useVoicePreferences();
  const voices = useLocalVoices();
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useRef<SpeechSynthesisUtterance | null>(null);
  const stop = () => {
    if (preview.current) {
      preview.current = null;
      window.speechSynthesis?.cancel();
    }
    setPreviewing(false);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels a preview still speaking through speechSynthesis on unmount
  useEffect(
    () => () => {
      if (preview.current) {
        preview.current = null;
        window.speechSynthesis?.cancel();
      }
    },
    [],
  );
  const play = () => {
    if (previewing) {
      stop();
      return;
    }
    const voice = selectLocalVoice(voices, navigator.language, preferences.voiceURI);
    if (!voice) return;
    setError(null);
    const utterance = new SpeechSynthesisUtterance(
      gt("The changes are ready. What would you like to explore next?"),
    );
    utterance.voice = voice;
    preview.current = utterance;
    setPreviewing(true);
    utterance.addEventListener("end", () => {
      if (preview.current !== utterance) return;
      preview.current = null;
      setPreviewing(false);
    });
    utterance.addEventListener("error", (event) => {
      if (preview.current !== utterance) return;
      preview.current = null;
      setPreviewing(false);
      if (!["canceled", "interrupted"].includes(event.error))
        setError(gt("Voice preview could not play. Try another voice."));
    });
    window.speechSynthesis.speak(utterance);
  };
  return (
    <SettingsSection
      id="voice"
      title={gt("Voice", { $context: "settings section" })}
      icon={<MicIcon className="size-4" />}
    >
      <SettingsRow
        id="voice-mode"
        title={gt("Mode", { $context: "voice input mode" })}
        description={
          preferences.mode === "dictation"
            ? gt("Edit your transcript before sending.")
            : gt("Send after a pause and hear spoken replies.")
        }
        control={
          <div className="w-full sm:w-56">
            <Select
              items={[
                { value: "dictation", label: gt("Dictation", { $context: "voice mode" }) },
                { value: "conversation", label: gt("Conversation", { $context: "voice mode" }) },
              ]}
              value={preferences.mode}
              onValueChange={(mode) => {
                if (mode !== "dictation" && mode !== "conversation") return;
                stop();
                setPreferences((current) => ({ ...current, mode }));
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Voice mode")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="dictation">
                  <T context="voice mode">Dictation</T>
                </SelectItem>
                <SelectItem value="conversation">
                  <T context="voice mode">Conversation</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          </div>
        }
      />
      <SettingsRow
        id="voice-speaking-voice"
        title={gt("Speaking voice")}
        description={
          error ??
          (voices.length
            ? gt("Local voices on this device.")
            : gt("No suitable local voice is installed for your language."))
        }
        control={
          <div className="flex items-center gap-2">
            <div className="w-48">
              <Select
                items={[
                  { value: "", label: gt("Recommended", { $context: "default voice option" }) },
                  ...voices.map((v) => ({ value: v.voiceURI, label: `${v.name} (${v.lang})` })),
                ]}
                value={
                  voices.some((voice) => voice.voiceURI === preferences.voiceURI)
                    ? preferences.voiceURI
                    : ""
                }
                onValueChange={(voiceURI) => {
                  if (voiceURI === null) return;
                  stop();
                  setPreferences((current) => ({ ...current, voiceURI }));
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Speaking voice")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="">
                    <T context="default voice option">Recommended</T>
                  </SelectItem>
                  {voices.map((v) => (
                    <SelectItem key={v.voiceURI} value={v.voiceURI}>
                      {v.name} ({v.lang})
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={previewing ? gt("Stop voice preview") : gt("Preview voice")}
                    disabled={!voices.length}
                    onClick={play}
                  />
                }
              >
                {previewing ? <SquareIcon /> : <PlayIcon />}
              </TooltipTrigger>
              <TooltipPopup>{previewing ? gt("Stop preview") : gt("Preview voice")}</TooltipPopup>
            </Tooltip>
          </div>
        }
      />
    </SettingsSection>
  );
}

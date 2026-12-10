import * as React from "react";
import { useEffect, useState } from "react";
import {
  FocusZone,
  FunctionalColorGroup,
  getFocusZone,
  getKeyBadgeMode,
  getZoneColorGroup,
  isSingleKeyShortcutsEnabled,
  KeyBadgeMode,
  subscribeFocusZone,
  subscribeKeyBadgeMode,
  subscribeSingleKeyShortcuts,
} from "../keyboardNav";

export type KeyBadgeScope = "landmark" | "local";

export interface KeyBadgeProps {
  keys: string;
  group?: FunctionalColorGroup;
  scope?: KeyBadgeScope;
  zone?: FocusZone;
  corner?: boolean;
  className?: string;
}

export const KeyBadge: React.FC<KeyBadgeProps> = ({
  keys,
  group,
  scope = "local",
  zone,
  corner = false,
  className,
}) => {
  const [mode, setMode] = useState<KeyBadgeMode>(() => getKeyBadgeMode());
  const [focusZone, setFocusZoneState] = useState<FocusZone>(() => getFocusZone());
  const [singleKeyEnabled, setSingleKeyEnabled] = useState<boolean>(() =>
    isSingleKeyShortcutsEnabled()
  );

  useEffect(() => {
    setMode(getKeyBadgeMode());
    const unsubMode = subscribeKeyBadgeMode(setMode);
    setFocusZoneState(getFocusZone());
    const unsubZone = subscribeFocusZone(setFocusZoneState);
    setSingleKeyEnabled(isSingleKeyShortcutsEnabled());
    const unsubSingle = subscribeSingleKeyShortcuts(setSingleKeyEnabled);
    return () => {
      unsubMode();
      unsubZone();
      unsubSingle();
    };
  }, []);

  if (mode === "hidden") {
    return null;
  }

  const resolvedGroup: FunctionalColorGroup =
    group ?? (zone ? getZoneColorGroup(zone) : "system");

  const isBareSingleKey =
    !/(ctrl|alt|meta|shift|cmd|f\d)/i.test(keys) && !/[+]/i.test(keys);

  const classes: string[] = [
    "pulex-key-badge",
    "pulex-key-badge--aaa",
    `is-group-${resolvedGroup}`,
    `pulex-key-badge--${scope}`,
  ];

  if (corner) {
    classes.push("pulex-key-badge--corner");
  }

  if (scope === "local") {
    if (mode === "always" || (zone !== undefined && focusZone === zone)) {
      classes.push("is-active-zone");
    } else {
      classes.push("is-dimmed");
    }
  }

  if (!singleKeyEnabled && isBareSingleKey) {
    classes.push("is-single-key-disabled");
  }

  if (className) {
    classes.push(className);
  }

  return (
    <kbd
      aria-hidden="true"
      data-pulex-contrast="aaa"
      className={classes.join(" ")}
    >
      {keys}
    </kbd>
  );
};

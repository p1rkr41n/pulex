import * as React from "react";
import { useEffect, useState } from "react";
import {
  FocusZone,
  FunctionalColorGroup,
  getFocusZone,
  getKeyBadgeMode,
  getZoneColorGroup,
  KeyBadgeMode,
  subscribeFocusZone,
  subscribeKeyBadgeMode,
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

  useEffect(() => {
    setMode(getKeyBadgeMode());
    const unsubMode = subscribeKeyBadgeMode(setMode);
    setFocusZoneState(getFocusZone());
    const unsubZone = subscribeFocusZone(setFocusZoneState);
    return () => {
      unsubMode();
      unsubZone();
    };
  }, []);

  if (mode === "hidden") {
    return null;
  }

  const resolvedGroup: FunctionalColorGroup =
    group ?? (zone ? getZoneColorGroup(zone) : "system");

  const classes: string[] = [
    "pulex-key-badge",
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

  if (className) {
    classes.push(className);
  }

  return (
    <kbd aria-hidden="true" className={classes.join(" ")}>
      {keys}
    </kbd>
  );
};

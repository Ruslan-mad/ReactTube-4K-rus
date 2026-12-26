import React, {createContext, useContext} from "react";

interface ContextState {
  onScreenFocused?: () => void;
  setHideDrawer?: (hide: boolean) => void;
  shouldDeferSearchFocus?: boolean;
}

const defState: ContextState = {
  onScreenFocused: () => console.warn("No Provider defined!"),
};

const context = createContext<ContextState>(defState);

interface Props {
  children: React.ReactNode;
  onScreenFocused?: () => void;
  setHideDrawer?: (hide: boolean) => void;
  shouldDeferSearchFocus?: boolean;
}

export default function DrawerContextProvider({
  children,
  onScreenFocused,
  setHideDrawer,
  shouldDeferSearchFocus,
}: Props) {
  return (
    <context.Provider
      value={{onScreenFocused, setHideDrawer, shouldDeferSearchFocus}}
      children={children}
    />
  );
}

export function useDrawerContext() {
  return useContext(context);
}

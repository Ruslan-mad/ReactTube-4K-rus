import {useNavigation} from "@react-navigation/native";
import React, {createContext, useCallback, useContext, useMemo} from "react";

import {ElementData} from "@/extraction/Types";
import {RootNavProp} from "@/navigation/RootStackNavigator";

interface ShelfVideoContextValue {
  setSelectedVideo: (video?: ElementData) => void;
  onElementFocused?: () => void;
}

const defaultValue: ShelfVideoContextValue = {
  setSelectedVideo: () => {},
};

const ShelfVideoContext = createContext<ShelfVideoContextValue>(defaultValue);

interface Props {
  children: React.ReactNode;
  onElementFocused?: () => void;
}

export default function ShelfVideoSelectorProvider({
  children,
  onElementFocused,
}: Props) {
  const navigation = useNavigation<RootNavProp>();
  const setSelectedVideo = useCallback(
    (video?: ElementData) => {
      if (video) navigation.navigate("VideoMenuContext", {element: video});
    },
    [navigation],
  );
  const value = useMemo(
    () => ({setSelectedVideo, onElementFocused}),
    [onElementFocused, setSelectedVideo],
  );

  return <ShelfVideoContext.Provider value={value} children={children} />;
}

export function useShelfVideoSelector() {
  return useContext(ShelfVideoContext);
}

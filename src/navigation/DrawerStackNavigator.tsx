import {createBottomTabNavigator} from "@react-navigation/bottom-tabs";
import React from "react";

import SettingsNavigator from "./SettingsNavigator";
import HomeScreen from "../screens/HomeScreen";
import LibraryScreen from "../screens/LibraryScreen";

import LoginScreen from "@/screens/LoginScreen";
import {MyYoutubeScreenTV} from "@/screens/MyYoutubeScreenTV";
import SearchScreen from "@/screens/SearchScreen";
import SubscriptionScreen from "@/screens/SubscriptionScreen";
import HistoryScreen from "@/screens/tv/HistoryScreen";
import {PlaylistsScreen} from "@/screens/tv/PlaylistsScreen";

export type RootDrawerParamList = {
  HomeFeed: undefined;
  SubscriptionScreen: undefined;
  SearchScreen: undefined;
  LoginScreen: undefined;
  SettingsScreen: undefined;
  LibraryScreen: undefined;
  HistoryScreen: undefined;
  PlaylistsScreen: undefined;
  MyYoutubeScreen: undefined;
};

const DrawerStack = createBottomTabNavigator<RootDrawerParamList>();

export default function DrawerStackNavigator() {
  return (
    <DrawerStack.Navigator
      initialRouteName={"HomeFeed"}
      screenOptions={{
        animation: "none",
        headerShown: false,
        lazy: true,
        tabBarStyle: {display: "none"},
      }}
      tabBar={() => null}>
      <DrawerStack.Screen name={"HomeFeed"} component={HomeScreen} />
      <DrawerStack.Screen name={"SearchScreen"} component={SearchScreen} />
      <DrawerStack.Screen name={"LoginScreen"} component={LoginScreen} />
      <DrawerStack.Screen
        name={"SettingsScreen"}
        component={SettingsNavigator}
      />
      <DrawerStack.Screen
        name={"SubscriptionScreen"}
        component={SubscriptionScreen}
      />
      <DrawerStack.Screen name={"LibraryScreen"} component={LibraryScreen} />
      <DrawerStack.Screen name={"HistoryScreen"} component={HistoryScreen} />
      <DrawerStack.Screen
        name={"MyYoutubeScreen"}
        component={MyYoutubeScreenTV}
      />
      <DrawerStack.Screen
        name={"PlaylistsScreen"}
        component={PlaylistsScreen}
      />
    </DrawerStack.Navigator>
  );
}

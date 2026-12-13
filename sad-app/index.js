import { registerRootComponent } from 'expo';

import App from './App';
import { registerCommsHeadlessTask } from './src/hooks/useRealCommsBridge';

// Register Android Notification Listener HeadlessJS task safely (no-op in Expo Go)
registerCommsHeadlessTask();

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);

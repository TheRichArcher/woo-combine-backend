// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAuth, setPersistence, browserLocalPersistence, connectAuthEmulator } from "firebase/auth";
import { getFirestore, connectFirestoreEmulator } from "firebase/firestore";
import { logger } from "./utils/logger";

// Your web app's Firebase configuration using Vite env variables
// Use dummy values for development if env vars are missing
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "dummy-api-key-for-testing",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "test.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || (import.meta.env.VITE_USE_FIREBASE_EMULATOR === "true" ? "demo-woo-combine" : "test-project"),
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "test-project.appspot.com",
  // messagingSenderId removed - not using Firebase messaging
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:123456789:web:dummy-app-id"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

if (import.meta.env.VITE_USE_FIREBASE_EMULATOR === "true") {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

// Persist auth in localStorage so sessions are shared across tabs (needed for email verification links)
setPersistence(auth, browserLocalPersistence).catch(() => {
  // Non-fatal in environments where persistence override is not supported
});

// Debug Firebase configuration in development only
logger.debug('FIREBASE', 'Firebase configuration loaded', {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ? '***SET***' : 'MISSING',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  isDev: import.meta.env.DEV
});

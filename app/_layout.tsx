/**
 * Root layout.
 *
 * The bare import of background-check MUST come before any screen renders so
 * that TaskManager.defineTask() is called during the JS bundle evaluation
 * phase — Expo requires tasks to be registered at module load time.
 */
import '@/lib/background-check';

import {SpaceGrotesk_500Medium, SpaceGrotesk_700Bold} from '@expo-google-fonts/space-grotesk';
import {
    Manrope_400Regular,
    Manrope_500Medium,
    Manrope_600SemiBold,
    Manrope_700Bold,
} from '@expo-google-fonts/manrope';
import {Stack} from 'expo-router';
import {useFonts} from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import {useEffect} from 'react';

import {AuthProvider} from '@/lib/auth';
import {resumePendingSecondCheck} from '@/lib/background-check';
import {appTheme} from '@/lib/theme';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
    const [fontsLoaded] = useFonts({
        SpaceGrotesk_500Medium,
        SpaceGrotesk_700Bold,
        Manrope_400Regular,
        Manrope_500Medium,
        Manrope_600SemiBold,
        Manrope_700Bold,
    });

    // On cold start, restart the background task if a second check was pending
    // when the app was last killed (e.g. iOS reclaimed memory mid-lecture).
    useEffect(() => {
        void resumePendingSecondCheck();
    }, []);

    useEffect(() => {
        if (fontsLoaded) {
            void SplashScreen.hideAsync();
        }
    }, [fontsLoaded]);

    if (!fontsLoaded) {
        return null;
    }

    return (
        <AuthProvider>
            <Stack
                screenOptions={{
                    headerShown: false,
                    contentStyle: {
                        backgroundColor: appTheme.colors.background,
                    },
                }}
            />
        </AuthProvider>
    );
}

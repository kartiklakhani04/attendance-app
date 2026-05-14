import { StatusBar } from 'expo-status-bar';
import { type PropsWithChildren, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { appTheme } from '@/lib/theme';

type AppShellProps = PropsWithChildren<{
  eyebrow?: string;
  title: string;
  subtitle: string;
  headerContent?: ReactNode;
  maxWidth?: number;
  hideTextBlock?: boolean;
}>;

export function AppShell({
  children,
  eyebrow,
  title,
  subtitle,
  headerContent,
  maxWidth = 560,
  hideTextBlock = false,
}: AppShellProps) {
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
      <StatusBar style="dark" />
      <View style={[styles.tint, styles.tintBlue]} />
      <View style={[styles.tint, styles.tintGreen]} />
      <View style={[styles.tint, styles.tintCream]} />
      <View style={[styles.tint, styles.tintPink]} />

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.stack, { maxWidth }]}>
          <View style={styles.hero}>
            {headerContent}
            {!hideTextBlock ? (
              <>
                {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
                <Text style={styles.title}>{title}</Text>
                <Text style={styles.subtitle}>{subtitle}</Text>
              </>
            ) : null}
          </View>

          <View style={styles.card}>{children}</View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: appTheme.colors.background,
  },
  tint: {
    position: 'absolute',
    borderRadius: appTheme.radius.pill,
  },
  tintBlue: {
    top: -90,
    right: -70,
    height: 290,
    width: 290,
    backgroundColor: appTheme.colors.lightBlue,
  },
  tintGreen: {
    top: 130,
    left: -110,
    height: 220,
    width: 220,
    backgroundColor: appTheme.colors.lightGreen,
  },
  tintCream: {
    bottom: 130,
    right: -110,
    height: 240,
    width: 240,
    backgroundColor: appTheme.colors.lightCream,
  },
  tintPink: {
    bottom: -30,
    left: -70,
    height: 210,
    width: 210,
    backgroundColor: appTheme.colors.lightPink,
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 24,
  },
  stack: {
    width: '100%',
    alignSelf: 'center',
    gap: 18,
  },
  hero: {
    gap: 10,
    borderRadius: appTheme.radius.xl,
    backgroundColor: appTheme.colors.whiteOverlay,
    borderColor: appTheme.colors.heroBorder,
    borderWidth: 1,
    padding: 22,
  },
  eyebrow: {
    color: appTheme.colors.attendanceBlueDark,
    fontFamily: appTheme.fonts.bodyBold,
    fontSize: 12,
    letterSpacing: 1.8,
    textTransform: 'uppercase',
  },
  title: {
    color: appTheme.colors.text,
    fontFamily: appTheme.fonts.displayBold,
    fontSize: 34,
    lineHeight: 40,
  },
  subtitle: {
    color: appTheme.colors.mutedText,
    fontFamily: appTheme.fonts.bodyRegular,
    fontSize: 16,
    lineHeight: 24,
    maxWidth: 480,
  },
  card: {
    gap: 18,
    borderRadius: appTheme.radius.xxl,
    backgroundColor: appTheme.colors.surface,
    borderColor: appTheme.colors.border,
    borderWidth: 1,
    padding: 22,
    shadowColor: '#88A6D8',
    shadowOffset: {
      width: 0,
      height: 18,
    },
    shadowOpacity: 0.16,
    shadowRadius: 30,
    elevation: 8,
  },
});

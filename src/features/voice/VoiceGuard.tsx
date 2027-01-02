import React from 'react';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { DevBuildRequired } from '../ocr/OcrGuard';

/**
 * Guard para Comandos de Voz — mesmo padrão do OcrGuard.
 * No Expo Go: exibe tela explicativa.
 * No development build: renderiza o filho.
 */
interface VoiceGuardProps {
  children: React.ReactNode;
  onFechar?: () => void;
}

export function VoiceGuard({ children, onFechar }: VoiceGuardProps) {
  const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

  if (isExpoGo) {
    return (
      <DevBuildRequired
        feature="Comandos de Voz"
        icon="🎤"
        onFechar={onFechar}
      />
    );
  }

  return <>{children}</>;
}

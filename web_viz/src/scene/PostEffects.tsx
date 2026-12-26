import React from 'react';
import { Bloom, EffectComposer, ToneMapping, Vignette } from '@react-three/postprocessing';
import { ToneMappingMode } from 'postprocessing';
import { QualityPreset } from '../types';

interface PostEffectsProps {
  quality: QualityPreset;
}

export const PostEffects: React.FC<PostEffectsProps> = ({ quality }) => {
  if (quality === 'performance') {
    return null;
  }

  return (
    <EffectComposer multisampling={quality === 'cinema' ? 4 : 0}>
      <Bloom
        mipmapBlur
        luminanceThreshold={1.08}
        intensity={quality === 'cinema' ? 0.92 : 0.65}
        radius={0.62}
      />
      <Vignette eskil={false} offset={0.26} darkness={0.38} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
    </EffectComposer>
  );
};

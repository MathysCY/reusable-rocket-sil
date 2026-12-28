import React from 'react';
import { Bloom, EffectComposer, ToneMapping, Vignette } from '@react-three/postprocessing';
import { ToneMappingMode } from 'postprocessing';
import { QualityPreset } from '../types';

interface PostEffectsProps {
  quality: QualityPreset;
  bloomScale?: number;
  vignetteEnabled?: boolean;
}

/**
 * Memoized post-processing pipeline with multisampling={0} to prevent Windows WebGL2/ANGLE
 * MSAA FBO resolve black-screen micro-flashes while preserving crisp Bloom + single ACES pass.
 */
export const PostEffects: React.FC<PostEffectsProps> = React.memo(
  ({ quality, bloomScale = 1.0, vignetteEnabled = true }) => {
    if (quality === 'performance') {
      return null;
    }

    const baseBloom = quality === 'cinema' ? 0.78 : 0.56;
    const bloomVal = Math.max(0, baseBloom * bloomScale);

    return (
      <EffectComposer multisampling={0}>
        <Bloom
          mipmapBlur
          luminanceThreshold={1.12}
          intensity={bloomVal}
          radius={0.58}
        />
        <Vignette eskil={false} offset={0.28} darkness={vignetteEnabled ? 0.32 : 0.0} />
        <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      </EffectComposer>
    );
  }
);

PostEffects.displayName = 'PostEffects';

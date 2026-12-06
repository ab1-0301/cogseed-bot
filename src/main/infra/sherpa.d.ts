declare module 'sherpa-onnx-node' {
  export interface OnlineStream { acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void; inputFinished(): void }
  export class OnlineRecognizer {
    constructor(options: {
      featConfig: { sampleRate: number; featureDim: number }; modelConfig: {
        transducer: { encoder: string; decoder: string; joiner: string };
        tokens: string; numThreads: number; provider: string; modelType: string
      }; decodingMethod: string; enableEndpoint: boolean
    });
    createStream(): OnlineStream;
    isReady(stream: OnlineStream): boolean;
    decode(stream: OnlineStream): void;
    isEndpoint(stream: OnlineStream): boolean;
    reset(stream: OnlineStream): void;
    getResult(stream: OnlineStream): { text: string };
  }
}

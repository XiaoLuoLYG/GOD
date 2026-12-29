export const emptyImageConfig = {
    image_provider: 'openai',
    image_api_base: '',
    image_model: '',
    image_api_key: '',
};

export type ImageConfig = typeof emptyImageConfig;

export function isRetiredOpenAIModel(config: ImageConfig): boolean {
    return config.image_model.trim() === 'gpt-image-1.5'
        && /^https:\/\/api\.openai\.com(?::443)?\/v1\/?$/i.test(config.image_api_base.trim());
}

// Only refresh fields that the user hasn't edited since the request started.
export function updateImageConfig(
    config: Record<string, { value: string }>,
    requested: ImageConfig,
    current: ImageConfig,
): ImageConfig {
    const field = (name: keyof ImageConfig, saved?: string) =>
        current[name] === requested[name] && saved ? saved : current[name];
    return {
        image_api_base: field('image_api_base', config.IMAGE_GEN_API_BASE?.value),
        image_model: field('image_model', config.IMAGE_GEN_MODEL_NAME?.value),
        image_provider: field('image_provider', config.IMAGE_GEN_PROVIDER?.value),
        image_api_key: current.image_api_key === requested.image_api_key ? '' : current.image_api_key,
    };
}

export const itemSprite = (identifier: string) => {
  return `/items/${identifier}.png`;
};

export const typeIcon = (type: string) => {
  const name = type[0].toUpperCase() + type.slice(1);

  return `https://championsbattledata.com/pokemon_champions_assets/types/${name}.png`;
};

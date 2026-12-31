// What the pretended phone is like in the current scene. The fakes read it.

export type Photo = 'solo_landscape' | 'duo_landscape' | 'solo_red_landscape' | 'empty_room';

export const device = {
  insets: { top: 0, bottom: 0, left: 0, right: 0 },
  photo: 'solo_landscape' as Photo,
  /** Only frames that a picture is taken of are drawn; the others only advance the game. */
  drawing: true,
};

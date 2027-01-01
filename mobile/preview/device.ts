// What the pretended phone is like in the current scene. The fakes read it.

export type Photo = 'solo_landscape' | 'duo_landscape' | 'solo_red_landscape' | 'empty_room';

/** Which side of them the people in the photo turn to the camera, for the detector only. */
export type Turned = 'front' | 'side' | 'back' | 'other_side';

export const device = {
  insets: { top: 0, bottom: 0, left: 0, right: 0 },
  photo: 'solo_landscape' as Photo,
  turned: 'front' as Turned,
  /** Only frames that a picture is taken of are drawn; the others only advance the game. */
  drawing: true,
};

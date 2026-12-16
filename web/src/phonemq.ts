// the line between a phone's pages and the desktop's, alone so any page can ask
export const PHONE_MQ = '(max-width: 760px), (pointer: coarse) and (max-height: 500px)';
export const isPhone = () => matchMedia(PHONE_MQ).matches;

import { json, type RequestHandler } from 'express';

/** 500 tickets do not fit in the default of 100 KB. */
const parseLargeBody = json({ limit: '4mb' });
const FILE_ROUTE = /^\/api\/v1\/projects\/(import|[^/]+\/tickets)\/?$/;

/** A larger JSON body for the two project file routes only. Register before app.init(). */
export const projectFileBody: RequestHandler = (req, res, next) => {
  if (FILE_ROUTE.test(req.path)) parseLargeBody(req, res, next);
  else next();
};

import * as THREE from 'three';
import { QuatTuple, Vec3Tuple } from './types';

// Exact proper right-handed orthogonal mapping:
//   Local Pad ENU (X East, Y North, Z Up)  -->  Three.js (X Right, Y Up, Z South)
//   (x_3js, y_3js, z_3js) = (x_enu, z_enu, -y_enu)
export const Q_ENU_TO_THREE = new THREE.Quaternion().setFromAxisAngle(
  new THREE.Vector3(1, 0, 0),
  -Math.PI / 2
);
export const Q_ENU_TO_THREE_INV = Q_ENU_TO_THREE.clone().invert();

const _tmpQ = new THREE.Quaternion();

export function enuToThree(v: Vec3Tuple): THREE.Vector3 {
  return new THREE.Vector3(v[0], v[2], -v[1]);
}

/** Zero-allocation ENU -> Three.js vector conversion for 60-144 FPS useFrame loops */
export function enuToThreeInto(v: Vec3Tuple, out: THREE.Vector3): THREE.Vector3 {
  return out.set(v[0], v[2], -v[1]);
}

/**
 * Convert Hamilton quaternion q_LB [w, x, y, z] (Body +Zb up -> ENU +Z up)
 * into a Three.js quaternion for a mesh authored with longitudinal axis +Y up.
 * Formula: q_three = Q_conv * q_LB * Q_conv^{-1}
 */
export function enuQuatToThree(q: QuatTuple): THREE.Quaternion {
  const qLb = new THREE.Quaternion(q[1], q[2], q[3], q[0]).normalize();
  return Q_ENU_TO_THREE.clone().multiply(qLb).multiply(Q_ENU_TO_THREE_INV).normalize();
}

/** Zero-allocation Hamilton quaternion ENU -> Three.js conversion for useFrame loops */
export function enuQuatToThreeInto(q: QuatTuple, out: THREE.Quaternion): THREE.Quaternion {
  _tmpQ.set(q[1], q[2], q[3], q[0]).normalize();
  return out.copy(Q_ENU_TO_THREE).multiply(_tmpQ).multiply(Q_ENU_TO_THREE_INV).normalize();
}
